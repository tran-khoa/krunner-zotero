#include "index.h"

#include <QFile>
#include <QSqlError>
#include <QSqlQuery>
#include <QString>
#include <algorithm>
#include <sstream>
#include <unordered_set>

#include "connection.h"
#include "zotero.h"


Q_LOGGING_CATEGORY(KRunnerZoteroIndex, "krunner-zotero/index")


using json = nlohmann::json;

constexpr int DB_VERSION = 2;

template <typename T>
std::string join(const std::vector<T>& vec, const char sep = ' ')
{
    std::ostringstream oss;
    for (size_t i = 0; i < vec.size(); ++i)
    {
        oss << vec[i];
        if (i != vec.size() - 1)
        {
            oss << sep;
        }
    }
    return oss.str();
}


namespace IndexSQL
{
// The rowid of `search` and the id of `data` are Zotero's itemID, as keys are only unique within a library
const std::array createTables = {QStringLiteral("DROP TABLE IF EXISTS data"),
                                 QStringLiteral("DROP TABLE IF EXISTS dbinfo"),
                                 QStringLiteral("DROP TABLE IF EXISTS search"),
                                 QStringLiteral(R"(
        CREATE VIRTUAL TABLE search USING fts5(
            key,
            title,
            shortTitle,
            doi,
            year,
            authors,
            tags,
            collections,
            notes,
            abstract,
            publisher
        )
        )"),
                                 QStringLiteral("CREATE TABLE data (id INTEGER PRIMARY KEY, obj TEXT NOT NULL)"),
                                 QStringLiteral("CREATE TABLE dbinfo (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL)"),
                                 QStringLiteral("INSERT INTO dbinfo VALUES('version', %1)").arg(DB_VERSION)};
const auto getInfo = QStringLiteral("SELECT value FROM dbinfo WHERE key = ?");
const auto setInfo = QStringLiteral("INSERT OR REPLACE INTO dbinfo (key, value) VALUES(?, ?)");
const auto insertOrReplaceSearch = QStringLiteral(
    "INSERT OR REPLACE "
    "INTO search (rowid, key, title, shortTitle, doi, year, authors, tags, collections, notes, abstract, publisher) "
    "VALUES(:rowid, :key, :title, :shortTitle, :doi, :year, :authors, :tags, :collections, :notes, :abstract, :publisher)");
const auto insertOrReplaceData = QStringLiteral("INSERT OR REPLACE INTO data (id, obj) VALUES(?, ?)");
const auto search = QStringLiteral(
    "SELECT data.obj, bm25(search, 0.0, 1.0, 1.0, 1.0, 1.0, 1.0, 0.7, 0.5, 0.4, 0.4, 0.4) AS score "
    "FROM search JOIN data ON data.id = search.rowid WHERE search MATCH ? "
    "ORDER BY score LIMIT 10");
const auto selectIds = QStringLiteral("SELECT id FROM data");
const auto selectData = QStringLiteral("SELECT obj FROM data WHERE id = ?");
const auto deleteSearch = QStringLiteral("DELETE FROM search WHERE rowid = ?");
const auto deleteData = QStringLiteral("DELETE FROM data WHERE id = ?");
const auto sourceState = QStringLiteral("source");
} // namespace IndexSQL

namespace
{
void check(const bool ok, const QSqlQuery &query)
{
    if (!ok)
        throw std::runtime_error(query.lastError().text().toStdString());
}

void check(const bool ok, const QSqlDatabase &db)
{
    if (!ok)
        throw std::runtime_error(db.lastError().text().toStdString());
}

/** Rolls back unless committed */
class Transaction
{
public:
    explicit Transaction(QSqlDatabase &db) : m_db(db) { check(m_db.transaction(), m_db); }
    ~Transaction()
    {
        if (!m_committed)
            m_db.rollback();
    }
    Q_DISABLE_COPY_MOVE(Transaction)

    void commit()
    {
        check(m_db.commit(), m_db);
        m_committed = true;
    }

private:
    QSqlDatabase &m_db;
    bool m_committed = false;
};

QString getInfo(const QSqlDatabase &db, const QString &key)
{
    QSqlQuery query(db);
    query.prepare(IndexSQL::getInfo);
    query.addBindValue(key);
    return query.exec() && query.next() ? query.value(0).toString() : QString();
}

bool isDamaged(const QString &path)
{
    Connection connection(path);
    QSqlQuery query(connection.db());
    if (query.exec(QStringLiteral("SELECT count(*) FROM sqlite_master")))
        return false;
    const auto code = query.lastError().nativeErrorCode();
    return code == QStringLiteral("11") || code == QStringLiteral("26"); // SQLITE_CORRUPT, SQLITE_NOTADB
}

QVariant getOrNull(const std::unordered_map<std::string, std::string> &m, const std::string &key)
{
    if (const auto it = m.find(key); it != m.end())
    {
        return QString::fromStdString(it->second);
    }
    return {};
}

void bindSearchValues(QSqlQuery &query, const ZoteroItem &item)
{
    std::vector<std::string> publishers;
    for (const auto publisherKey : {"publisher", "journalAbbreviation", "conferenceName", "proceedingsTitle", "websiteTitle"})
    {
        if (const auto it = item.meta.find(publisherKey); it != item.meta.end())
        {
            publishers.emplace_back(it->second);
        }
    }
    query.bindValue(QStringLiteral(":rowid"), item.id);
    query.bindValue(QStringLiteral(":key"), QString::fromStdString(item.key));
    query.bindValue(QStringLiteral(":title"), item.title());
    query.bindValue(QStringLiteral(":shortTitle"), getOrNull(item.meta, "shortTitle"));
    query.bindValue(QStringLiteral(":doi"), getOrNull(item.meta, "DOI"));
    query.bindValue(QStringLiteral(":abstract"), getOrNull(item.meta, "abstractNote"));
    query.bindValue(QStringLiteral(":year"), item.year());
    query.bindValue(QStringLiteral(":publisher"), QString::fromStdString(join(publishers)));
    query.bindValue(QStringLiteral(":authors"), QString::fromStdString(join(item.authors)));
    query.bindValue(QStringLiteral(":tags"), QString::fromStdString(join(item.tags)));
    query.bindValue(QStringLiteral(":collections"), QString::fromStdString(join(item.collections)));
    query.bindValue(QStringLiteral(":notes"), QString::fromStdString(join(item.note)));
}

/** Matches items that contain all words, in any order and field. Words may be incomplete, as results are shown while typing. */
QString toMatchExpression(const QString &needle)
{
    const auto quote = [](QString text) { return QStringLiteral("\"%1\" *").arg(text.replace(QStringLiteral("\""), QStringLiteral("\"\""))); };
    QStringList words;
    for (const auto &word : needle.split(QRegularExpression(QStringLiteral("\\s+")), Qt::SkipEmptyParts))
    {
        // Lone punctuation is not indexed
        if (std::ranges::any_of(word, [](const QChar c) { return c.isLetterOrNumber() || c.isSurrogate(); }))
            words << quote(word);
    }
    // Searching for the whole text as well ranks items higher that contain the words next to each other
    return words.size() > 1 ? QStringLiteral("%1 OR (%2)").arg(quote(needle), words.join(QLatin1Char(' '))) : quote(needle);
}

void synchronize(QSqlDatabase &db, ZoteroSnapshot &snapshot)
{
    Transaction transaction(db);

    std::unordered_set<int> removedIds;
    {
        QSqlQuery query(db);
        check(query.exec(IndexSQL::selectIds), query);
        while (query.next())
            removedIds.insert(query.value(0).toInt());
    }

    QSqlQuery selectData(db), replaceSearch(db), replaceData(db);
    check(selectData.prepare(IndexSQL::selectData), selectData);
    check(replaceSearch.prepare(IndexSQL::insertOrReplaceSearch), replaceSearch);
    check(replaceData.prepare(IndexSQL::insertOrReplaceData), replaceData);

    // Zotero's timestamps do not cover all changes, so compare the items themselves
    int changed = 0;
    for (const ZoteroItem &&item : snapshot.items())
    {
        const bool known = removedIds.erase(item.id) > 0;
        const auto obj = QString::fromStdString(json(item).dump());
        if (known)
        {
            selectData.bindValue(0, item.id);
            check(selectData.exec(), selectData);
            const bool unchanged = selectData.next() && selectData.value(0).toString() == obj;
            selectData.finish();
            if (unchanged)
                continue;
        }
        bindSearchValues(replaceSearch, item);
        check(replaceSearch.exec(), replaceSearch);
        replaceData.bindValue(0, item.id);
        replaceData.bindValue(1, obj);
        check(replaceData.exec(), replaceData);
        ++changed;
    }

    for (const auto &statement : {IndexSQL::deleteSearch, IndexSQL::deleteData})
    {
        QSqlQuery query(db);
        check(query.prepare(statement), query);
        for (const int id : removedIds)
        {
            query.bindValue(0, id);
            check(query.exec(), query);
        }
    }

    QSqlQuery setInfo(db);
    setInfo.prepare(IndexSQL::setInfo);
    setInfo.addBindValue(IndexSQL::sourceState);
    setInfo.addBindValue(snapshot.state());
    check(setInfo.exec(), setInfo);

    transaction.commit();
    qCInfo(KRunnerZoteroIndex) << "Index updated," << changed << "item(s) added or changed," << removedIds.size() << "removed";
}
} // namespace


bool Index::setup() const
{
    qCDebug(KRunnerZoteroIndex) << "Setting up index...";
    if (isDamaged(m_dbIndexPath))
    {
        qCWarning(KRunnerZoteroIndex) << "Index is damaged, creating a new one";
        QFile::remove(m_dbIndexPath);
    }
    try
    {
        Connection connection(m_dbIndexPath);
        auto &db = connection.db();
        check(db.isOpen(), db);
        if (getInfo(db, QStringLiteral("version")) == QString::number(DB_VERSION))
            return false;

        qCInfo(KRunnerZoteroIndex) << "Creating tables...";
        Transaction transaction(db);
        for (const QString &statement : IndexSQL::createTables)
        {
            QSqlQuery query(db);
            check(query.exec(statement), query);
        }
        transaction.commit();
    }
    catch (const std::exception &e)
    {
        qCCritical(KRunnerZoteroIndex) << "Failed to create index:" << e.what();
        return false;
    }
    update();
    return true;
}

void Index::update() const
{
    try
    {
        Connection connection(m_dbIndexPath);
        auto &db = connection.db();
        check(db.isOpen(), db);
        if (getInfo(db, IndexSQL::sourceState) == m_zotero.state())
        {
            qCDebug(KRunnerZoteroIndex) << "Index is up to date.";
            return;
        }
        if (const auto snapshot = m_zotero.snapshot())
            synchronize(db, *snapshot);
    }
    catch (const std::exception &e)
    {
        // Keep the old index, the next update tries again
        qCCritical(KRunnerZoteroIndex) << "Failed to update index:" << e.what();
    }
}

std::vector<std::pair<ZoteroItem, float>> Index::search(QString&& needle) const
{
    std::vector<std::pair<ZoteroItem, float>> result;
    Connection connection(m_dbIndexPath, QStringLiteral("QSQLITE_OPEN_READONLY"));
    if (!connection.db().isOpen())
    {
        qCCritical(KRunnerZoteroIndex) << "Failed to open Index database: " << connection.db().lastError().text();
        return result;
    }
    QSqlQuery query(connection.db());
    query.prepare(IndexSQL::search);
    query.addBindValue(toMatchExpression(needle));
    if (!query.exec())
    {
        qCCritical(KRunnerZoteroIndex) << "Failed to search Index: " << query.lastError().text();
        return result;
    }
    while (query.next())
    {
        try
        {
            result.emplace_back(json::parse(query.value(0).toString().toStdString()).get<ZoteroItem>(), query.value(1).toFloat());
        }
        catch (const json::exception &e)
        {
            qCWarning(KRunnerZoteroIndex) << "Skipping unreadable item in index:" << e.what();
        }
    }
    return result;
}
