#include <QTemporaryDir>
#include <QTest>

#include <atomic>
#include <memory>
#include <thread>

#include "index.h"
#include "zoterodb.h"

using namespace Qt::StringLiterals;

class IndexTest : public QObject
{
    Q_OBJECT

    QTemporaryDir m_base;
    QTemporaryDir m_tmp;
    std::unique_ptr<QTemporaryDir> m_dir;
    QString m_zoteroPath;
    QString m_indexPath;

    [[nodiscard]] Index index() const { return {m_indexPath, Zotero(m_zoteroPath)}; }

    [[nodiscard]] QStringList find(const QString &needle) const
    {
        QStringList keys;
        for (const auto &[item, score] : index().search(QString(needle)))
            keys << QString::fromStdString(item.key);
        keys.sort();
        return keys;
    }

    [[nodiscard]] ZoteroItem findOne(const QString &needle) const
    {
        const auto results = index().search(QString(needle));
        return results.size() == 1 ? results.front().first : ZoteroItem{};
    }

    /** Changes are detected by file modification time, so make sure it differs */
    static void waitForNewTimestamp() { QTest::qWait(30); }

    [[nodiscard]] QStringList tempFiles() const { return QDir(m_tmp.path()).entryList(QDir::AllEntries | QDir::Hidden | QDir::NoDotAndDotDot); }

private Q_SLOTS:
    void initTestCase()
    {
        QVERIFY(m_tmp.isValid());
        qputenv("TMPDIR", m_tmp.path().toLocal8Bit());
    }

    void init()
    {
        m_dir = std::make_unique<QTemporaryDir>(m_base.filePath(u"XXXXXX"_s));
        QVERIFY(m_dir->isValid());
        m_zoteroPath = m_dir->filePath(u"zotero.sqlite"_s);
        m_indexPath = m_dir->filePath(u"index.sqlite"_s);
    }

    void cleanup()
    {
        // Neither copies of the Zotero database nor database connections may pile up
        QCOMPARE(tempFiles(), QStringList());
        QCOMPARE(QSqlDatabase::connectionNames(), QStringList());
        m_dir.reset();
    }

    void findsItemByAnyField_data()
    {
        QTest::addColumn<QString>("needle");
        for (const auto needle : {"Continual", "continual LEARNING", "CLShort", "10.1000/xyz123", "2022", "Mirzadeh", "Iman Mirzadeh", "mytag", "Mycollection",
                                  "mynote", "myabstract", "NeurIPS"})
            QTest::newRow(needle) << QString::fromLatin1(needle);
    }

    void findsItemByAnyField()
    {
        QFETCH(QString, needle);
        ZoteroDb db(m_zoteroPath);
        const int item = db.addArticle(u"AAAA1111"_s, u"Continual Learning"_s);
        db.setField(item, u"shortTitle"_s, u"CLShort"_s);
        db.setField(item, u"DOI"_s, u"10.1000/xyz123"_s);
        db.setField(item, u"date"_s, u"2022-02-01 2022-02-01"_s);
        db.setField(item, u"abstractNote"_s, u"with myabstract text"_s);
        db.setField(item, u"conferenceName"_s, u"NeurIPS"_s);
        db.addAuthor(item, u"Iman"_s, u"Mirzadeh"_s, 0);
        db.addTag(item, u"mytag"_s);
        db.addToCollection(item, u"Mycollection"_s);
        db.addNote(item, u"NOTE1111"_s, u"<p>mynote</p>"_s);
        db.addArticle(u"BBBB2222"_s, u"Something else"_s);

        QVERIFY(index().setup());
        QCOMPARE(find(needle), QStringList(u"AAAA1111"_s));
    }

    void findsPartialWords_data()
    {
        QTest::addColumn<QString>("needle");
        QTest::addColumn<bool>("found");
        for (const auto needle : {"neu", "Neura", "neural", "neural net", "neural networks", "mirz", "Iman Mir", "10.1000/xy", "göd", "neu networks", "networks neu", "mirz neural",
                                  "gödel iman 10.1000/xyz123", "neural - networks", "neural & mirzadeh", "  neural   mirzadeh ", "neural 😀"})
            QTest::newRow(needle) << QString::fromUtf8(needle) << true;
        // Only the end of a word can be missing, and all words have to match
        for (const auto needle : {"eural", "neuralx", "neural missing", "neural OR missing", "neural NOT mirzadeh"})
            QTest::newRow(needle) << QString::fromUtf8(needle) << false;
    }

    void findsPartialWords()
    {
        QFETCH(QString, needle);
        QFETCH(bool, found);
        ZoteroDb db(m_zoteroPath);
        const int item = db.addArticle(u"AAAA1111"_s, u"Neural Networks after Gödel"_s);
        db.setField(item, u"DOI"_s, u"10.1000/xyz123"_s);
        db.addAuthor(item, u"Iman"_s, u"Mirzadeh"_s, 0);
        index().setup();
        QCOMPARE(find(needle).size(), found ? 1 : 0);
    }

    void adjacentWordsRankFirst()
    {
        ZoteroDb db(m_zoteroPath);
        db.addArticle(u"AAAA1111"_s, u"Networks that are neural"_s);
        db.addArticle(u"BBBB2222"_s, u"Some rather long title that mentions neural networks near the end"_s);
        db.addArticle(u"CCCC3333"_s, u"Neural things"_s);
        index().setup();
        const auto results = index().search(u"neural networks"_s);
        QCOMPARE(results.size(), 2);
        QCOMPARE(results[0].first.key, "BBBB2222");
        QCOMPARE(results[1].first.key, "AAAA1111");
    }

    void searchHandlesSpecialCharacters_data()
    {
        QTest::addColumn<QString>("needle");
        QTest::addColumn<bool>("found");
        QTest::newRow("quote") << u"\"quoted\" title"_s << true;
        QTest::newRow("single quote") << u"quoted' title"_s << true;
        QTest::newRow("umlaut") << u"Gödel"_s << true;
        QTest::newRow("operator") << u"quoted AND title"_s << false;
        QTest::newRow("wildcard") << u"***"_s << false;
        QTest::newRow("open quote") << u"\""_s << false;
        QTest::newRow("empty") << QString() << false;
        QTest::newRow("sql") << u"'); DROP TABLE search; --"_s << false;
    }

    void searchHandlesSpecialCharacters()
    {
        QFETCH(QString, needle);
        QFETCH(bool, found);
        ZoteroDb db(m_zoteroPath);
        db.addArticle(u"AAAA1111"_s, u"A \"quoted\" title by Gödel"_s);
        index().setup();
        QCOMPARE(find(needle).size(), found ? 1 : 0);
        QCOMPARE(find(u"quoted"_s).size(), 1);
    }

    void year_data()
    {
        QTest::addColumn<QString>("date");
        QTest::addColumn<QString>("year");
        QTest::newRow("full") << u"2022-02-01 2022-02-01"_s << u"2022"_s;
        QTest::newRow("year only") << u"2022-00-00 2022"_s << u"2022"_s;
        QTest::newRow("not parsed by Zotero") << u"0000-00-00 in press"_s << QString();
        QTest::newRow("none") << QString() << QString();
    }

    void year()
    {
        QFETCH(QString, date);
        QFETCH(QString, year);
        ZoteroItem item{};
        if (!date.isEmpty())
            item.meta["date"] = date.toStdString();
        QCOMPARE(item.year(), year);
    }

    void authors()
    {
        ZoteroDb db(m_zoteroPath);
        const int item = db.addArticle(u"AAAA1111"_s, u"Three"_s);
        db.addAuthor(item, u"C"_s, u"Third"_s, 2);
        db.addAuthor(item, u"A"_s, u"First"_s, 0);
        db.addAuthor(item, u"B"_s, u"Second"_s, 1);
        const int institution = db.addArticle(u"BBBB2222"_s, u"Institution"_s);
        db.addAuthor(institution, QString(), u"OpenAI"_s, 0);
        index().setup();
        QCOMPARE(findOne(u"Three"_s).authors, (std::vector<std::string>{"A First", "B Second", "C Third"}));
        QCOMPARE(findOne(u"Three"_s).authorSummary(), u"A First et al."_s);
        QCOMPARE(findOne(u"Institution"_s).authorSummary(), u"OpenAI"_s);
    }

    void attachments()
    {
        ZoteroDb db(m_zoteroPath);
        const int item = db.addArticle(u"AAAA1111"_s, u"Paper"_s);
        db.addAttachment(item, u"LINK1111"_s, QVariant());
        const int pdf = db.addAttachment(item, u"PDF11111"_s, u"storage:paper.pdf"_s);
        db.setField(pdf, u"title"_s, u"Preprint PDF"_s);
        index().setup();
        const auto found = findOne(u"Paper"_s);
        QCOMPARE(found.attachments.size(), 1);
        QCOMPARE(found.attachments[0].key, "PDF11111");
        QCOMPARE(found.attachments[0].path, "storage:paper.pdf");
        QCOMPARE(found.attachments[0].title, "Preprint PDF");
        QCOMPARE(found.attachments[0].contentType, "application/pdf");
    }

    void ignoresTrashedAttachments()
    {
        ZoteroDb db(m_zoteroPath);
        const int item = db.addArticle(u"AAAA1111"_s, u"Paper"_s);
        db.trash(db.addAttachment(item, u"OLD11111"_s, u"storage:old.pdf"_s));
        db.addAttachment(item, u"NEW11111"_s, u"storage:new.pdf"_s);
        index().setup();
        const auto found = findOne(u"Paper"_s);
        QCOMPARE(found.attachments.size(), 1);
        QCOMPARE(found.attachments[0].key, "NEW11111");
    }

    // itemDataValues.value has no type, so numbers can be stored as such
    void numericValues()
    {
        ZoteroDb db(m_zoteroPath);
        const int item = db.addArticle(u"AAAA1111"_s, u"Paper"_s);
        db.setField(item, u"volume"_s, 12);
        db.setField(db.addAttachment(item, u"PDF11111"_s, u"storage:1984.pdf"_s), u"title"_s, 1984);
        index().setup();
        const auto found = findOne(u"Paper"_s);
        QCOMPARE(found.meta.at("volume"), "12");
        QCOMPARE(found.attachments.at(0).title, "1984");
    }

    void updateAddsNewItem()
    {
        ZoteroDb db(m_zoteroPath);
        db.addArticle(u"AAAA1111"_s, u"Paper one"_s);
        index().setup();
        waitForNewTimestamp();
        db.addArticle(u"BBBB2222"_s, u"Paper two"_s);
        index().update();
        QCOMPARE(find(u"Paper"_s), QStringList({u"AAAA1111"_s, u"BBBB2222"_s}));
    }

    void updateAddsItemSyncedFromOtherDevice()
    {
        ZoteroDb db(m_zoteroPath);
        db.addArticle(u"AAAA1111"_s, u"Paper one"_s);
        index().setup();
        waitForNewTimestamp();
        db.addArticle(u"BBBB2222"_s, u"Paper two"_s, ZoteroDb::utc(-7 * 24 * 3600));
        index().update();
        QCOMPARE(find(u"Paper"_s), QStringList({u"AAAA1111"_s, u"BBBB2222"_s}));
    }

    void updateNoticesNewAttachment()
    {
        ZoteroDb db(m_zoteroPath);
        const int item = db.addArticle(u"AAAA1111"_s, u"Paper"_s, ZoteroDb::utc(-24 * 3600));
        db.exec(u"UPDATE items SET clientDateModified = dateModified"_s);
        index().setup();
        waitForNewTimestamp();
        db.addAttachment(item, u"PDF11111"_s, u"storage:paper.pdf"_s);
        index().update();
        QCOMPARE(findOne(u"Paper"_s).attachments.size(), 1);
    }

    void updateNoticesTrashedAttachment()
    {
        ZoteroDb db(m_zoteroPath);
        const int item = db.addArticle(u"AAAA1111"_s, u"Paper"_s, ZoteroDb::utc(-24 * 3600));
        const int pdf = db.addAttachment(item, u"PDF11111"_s, u"storage:paper.pdf"_s);
        db.exec(u"UPDATE items SET clientDateModified = '2020-01-01 00:00:00'"_s);
        index().setup();
        waitForNewTimestamp();
        db.trash(pdf);
        index().update();
        QCOMPARE(findOne(u"Paper"_s).key, "AAAA1111");
        QCOMPARE(findOne(u"Paper"_s).attachments.size(), 0);
    }

    void updateNoticesNewCollection()
    {
        ZoteroDb db(m_zoteroPath);
        const int item = db.addArticle(u"AAAA1111"_s, u"Paper"_s, ZoteroDb::utc(-24 * 3600));
        index().setup();
        waitForNewTimestamp();
        db.addToCollection(item, u"Mycollection"_s);
        index().update();
        QCOMPARE(find(u"Mycollection"_s), QStringList(u"AAAA1111"_s));
    }

    void updateRemovesTrashedItems()
    {
        ZoteroDb db(m_zoteroPath);
        db.addArticle(u"AAAA1111"_s, u"Paper one"_s);
        const int second = db.addArticle(u"BBBB2222"_s, u"Paper two"_s);
        index().setup();
        QCOMPARE(find(u"Paper"_s).size(), 2);
        waitForNewTimestamp();
        db.trash(second);
        index().update();
        QCOMPARE(find(u"Paper"_s), QStringList(u"AAAA1111"_s));
    }

    void updateRemovesLastItem()
    {
        ZoteroDb db(m_zoteroPath);
        const int item = db.addArticle(u"AAAA1111"_s, u"Paper"_s);
        index().setup();
        waitForNewTimestamp();
        db.trash(item);
        index().update();
        QCOMPARE(find(u"Paper"_s), QStringList());
    }

    void updateSkipsUnchangedDatabase()
    {
        {
            ZoteroDb db(m_zoteroPath);
            db.addArticle(u"AAAA1111"_s, u"Paper"_s);
        }
        index().setup();
        waitForNewTimestamp();
        // Changed file without changed items, e.g. a preference. One update has to be enough.
        QFile file(m_zoteroPath);
        QVERIFY(file.open(QFile::ReadWrite));
        QVERIFY(file.setFileTime(QDateTime::currentDateTime(), QFileDevice::FileModificationTime));
        file.close();
        index().update();
        const auto indexed = QFileInfo(m_indexPath).lastModified();
        QVERIFY(indexed >= QFileInfo(m_zoteroPath).lastModified());
        waitForNewTimestamp();
        index().update();
        QCOMPARE(QFileInfo(m_indexPath).lastModified(), indexed);
    }

    // Zotero >= 10
    void readsChangesFromWal()
    {
        ZoteroDb db(m_zoteroPath, true);
        db.addArticle(u"AAAA1111"_s, u"Paper one"_s);
        QVERIFY(QFileInfo(m_zoteroPath + u"-wal"_s).size() > 0);
        index().setup();
        QCOMPARE(find(u"Paper"_s), QStringList(u"AAAA1111"_s));
        waitForNewTimestamp();
        db.addArticle(u"BBBB2222"_s, u"Paper two"_s);
        index().update();
        QCOMPARE(find(u"Paper"_s), QStringList({u"AAAA1111"_s, u"BBBB2222"_s}));
    }

    void zoteroInstalledLater()
    {
        index().setup();
        QCOMPARE(find(u"Paper"_s), QStringList());
        waitForNewTimestamp();
        ZoteroDb db(m_zoteroPath);
        db.addArticle(u"AAAA1111"_s, u"Paper"_s, u"2020-01-01 00:00:00"_s);
        index().update();
        QCOMPARE(find(u"Paper"_s), QStringList(u"AAAA1111"_s));
    }

    void damagedZoteroDatabaseKeepsIndex()
    {
        {
            ZoteroDb db(m_zoteroPath);
            db.addArticle(u"AAAA1111"_s, u"Paper"_s);
        }
        index().setup();
        waitForNewTimestamp();
        QFile file(m_zoteroPath);
        QVERIFY(file.open(QFile::WriteOnly | QFile::Truncate));
        file.write("this is not a database");
        file.close();
        index().update();
        QCOMPARE(find(u"Paper"_s), QStringList(u"AAAA1111"_s));
        QVERIFY(QFile::remove(m_zoteroPath));
        index().update();
        QCOMPARE(find(u"Paper"_s), QStringList(u"AAAA1111"_s));
    }

    void failedUpdateIsRepeated()
    {
        index().setup();
        QVERIFY(QDir(m_dir->path()).mkdir(u"zotero.sqlite"_s));
        index().update();
        QVERIFY(QDir(m_zoteroPath).removeRecursively());
        ZoteroDb db(m_zoteroPath);
        db.addArticle(u"AAAA1111"_s, u"Paper"_s);
        index().update();
        QCOMPARE(find(u"Paper"_s), QStringList(u"AAAA1111"_s));
    }

    void damagedIndexIsRebuilt()
    {
        ZoteroDb db(m_zoteroPath);
        db.addArticle(u"AAAA1111"_s, u"Paper"_s);
        QFile file(m_indexPath);
        QVERIFY(file.open(QFile::WriteOnly));
        file.write(QByteArray(8192, 'x'));
        file.close();
        QCOMPARE(find(u"Paper"_s), QStringList());
        QVERIFY(index().setup());
        QCOMPARE(find(u"Paper"_s), QStringList(u"AAAA1111"_s));
    }

    // Keys are only unique within a library
    void groupLibraries()
    {
        ZoteroDb db(m_zoteroPath);
        db.exec(u"INSERT INTO groups VALUES (4711, 2)"_s);
        const int own = db.addArticle(u"AAAA1111"_s, u"Own paper"_s);
        db.addAttachment(own, u"PDF11111"_s, u"storage:own.pdf"_s);
        const int shared = db.exec(u"INSERT INTO items (itemTypeID, libraryID, key) VALUES (1, 2, 'AAAA1111')"_s);
        db.setField(shared, u"title"_s, u"Shared paper"_s);
        index().setup();
        QCOMPARE(findOne(u"Own"_s).url(), QUrl(u"zotero://open-pdf/library/items/PDF11111"_s));
        QCOMPARE(findOne(u"Shared"_s).url(), QUrl(u"zotero://select/groups/4711/items/AAAA1111"_s));
        db.addAttachment(shared, u"PDF22222"_s, u"storage:shared.pdf"_s);
        waitForNewTimestamp();
        index().update();
        QCOMPARE(findOne(u"Shared"_s).url(), QUrl(u"zotero://open-pdf/groups/4711/items/PDF22222"_s));
    }

    void ignoresFeeds()
    {
        ZoteroDb db(m_zoteroPath);
        db.exec(u"INSERT INTO feedItems VALUES (?)"_s, {db.addArticle(u"AAAA1111"_s, u"Paper"_s)});
        index().setup();
        QCOMPARE(find(u"Paper"_s), QStringList());
    }

    void searchWithoutIndex() { QCOMPARE(find(u"Paper"_s), QStringList()); }

    void outdatedIndexIsRebuilt()
    {
        ZoteroDb db(m_zoteroPath);
        db.addArticle(u"AAAA1111"_s, u"Paper"_s);
        const auto name = u"old"_s;
        {
            auto old = QSqlDatabase::addDatabase(u"QSQLITE"_s, name);
            old.setDatabaseName(m_indexPath);
            QVERIFY(old.open());
            QSqlQuery query(old);
            QVERIFY(query.exec(u"CREATE TABLE dbinfo (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL)"_s));
            QVERIFY(query.exec(u"INSERT INTO dbinfo VALUES ('version', 0)"_s));
            QVERIFY(query.exec(u"CREATE TABLE data (outdated TEXT)"_s));
            QVERIFY(query.exec(u"CREATE VIRTUAL TABLE search USING fts5(outdated)"_s));
        }
        QSqlDatabase::removeDatabase(name);
        QVERIFY(index().setup());
        QCOMPARE(find(u"Paper"_s), QStringList(u"AAAA1111"_s));
        QVERIFY(!index().setup());
    }

    void zoteroWritesDuringUpdate_data()
    {
        QTest::addColumn<bool>("wal");
        QTest::newRow("wal") << true;
        QTest::newRow("journal") << false;
    }

    void zoteroWritesDuringUpdate()
    {
        QFETCH(bool, wal);
        std::atomic<bool> ready = false, stop = false;
        std::atomic<int> pairs = 0;
        std::thread zotero([&] {
            ZoteroDb db(m_zoteroPath, wal);
            db.exec(u"PRAGMA synchronous=OFF"_s);
            ready = true;
            while (!stop) {
                // Always adds two items at once, so the index must never contain an odd number
                db.exec(u"BEGIN"_s);
                db.addArticle(u"A%1"_s.arg(pairs), u"Paper %1"_s.arg(pairs));
                db.addArticle(u"B%1"_s.arg(pairs), u"Paper %1"_s.arg(pairs));
                db.exec(u"COMMIT"_s);
                if (++pairs % 20 == 0)
                    db.exec(u"PRAGMA wal_checkpoint(TRUNCATE)"_s);
                std::this_thread::sleep_for(std::chrono::milliseconds(pairs % 10));
            }
        });
        const auto count = [this] {
            Connection connection(m_indexPath);
            QSqlQuery query(connection.db());
            return query.exec(u"SELECT count(*) FROM data"_s) && query.next() ? query.value(0).toInt() : -1;
        };
        while (!ready)
            QTest::qWait(1);
        index().setup();
        QList<int> counts;
        QElapsedTimer timer;
        for (timer.start(); timer.elapsed() < 1500;) {
            index().update();
            counts << count();
        }
        stop = true;
        zotero.join();
        QVERIFY(std::ranges::is_sorted(counts));
        QVERIFY(std::ranges::all_of(counts, [](const int n) { return n >= 0 && n % 2 == 0; }));
        qInfo() << counts.size() << "updates while" << pairs.load() << "pairs were written, last one saw" << counts.last();
        index().update();
        QCOMPARE(count(), 2 * pairs);
    }

    void stoppingEarlyCleansUp()
    {
        ZoteroDb db(m_zoteroPath);
        db.addArticle(u"AAAA1111"_s, u"Paper one"_s);
        db.addArticle(u"BBBB2222"_s, u"Paper two"_s);
        const auto snapshot = Zotero(m_zoteroPath).snapshot();
        QVERIFY(snapshot);
        for (const auto &&item : snapshot->items()) {
            QVERIFY(!item.key.empty());
            break;
        }
    }

    void largeLibrary()
    {
        ZoteroDb db(m_zoteroPath);
        db.exec(u"BEGIN"_s);
        for (int i = 0; i < 5000; ++i)
            db.addArticle(u"K%1"_s.arg(i, 7, 10, QLatin1Char('0')), u"Paper number%1"_s.arg(i));
        db.exec(u"COMMIT"_s);
        QElapsedTimer timer;
        timer.start();
        index().setup();
        qInfo() << "Indexed 5000 items in" << timer.elapsed() << "ms";
        QCOMPARE(find(u"number4999"_s), QStringList(u"K0004999"_s));
        QCOMPARE(find(u"Paper"_s).size(), 10);
        timer.start();
        QCOMPARE(find(u"num"_s).size(), 10);
        qInfo() << "Searched 5000 partial matches in" << timer.elapsed() << "ms";
        timer.start();
        QCOMPARE(find(u"num pap"_s).size(), 10);
        qInfo() << "Searched 5000 matches of two words in" << timer.elapsed() << "ms";
    }
};

QTEST_GUILESS_MAIN(IndexTest)

#include "indextest.moc"
