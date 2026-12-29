#pragma once

#include <QDateTime>
#include <QSqlDatabase>
#include <QSqlError>
#include <QSqlQuery>
#include <QTimeZone>
#include <QUuid>
#include <QVariant>

/** A small Zotero database, with the tables and columns of Zotero's userdata.sql that the plugin reads. */
class ZoteroDb
{
public:
    enum Type { Article = 1, Case, AttachmentType, NoteType };

    explicit ZoteroDb(const QString &path, const bool wal = false) : m_name(QUuid::createUuid().toString())
    {
        m_db = QSqlDatabase::addDatabase(QStringLiteral("QSQLITE"), m_name);
        m_db.setDatabaseName(path);
        if (!m_db.open())
            qFatal("Cannot create test database");
        // Zotero >= 10 uses WAL and keeps changes there while it is running
        exec(wal ? QStringLiteral("PRAGMA journal_mode=WAL") : QStringLiteral("PRAGMA journal_mode=DELETE"));
        exec(QStringLiteral("PRAGMA wal_autocheckpoint=0"));
        for (const auto &sql : {
                 "CREATE TABLE itemTypes (itemTypeID INTEGER PRIMARY KEY, typeName TEXT)",
                 "INSERT INTO itemTypes VALUES (1, 'journalArticle'), (2, 'case'), (3, 'attachment'), (4, 'note')",
                 "CREATE TABLE fields (fieldID INTEGER PRIMARY KEY, fieldName TEXT UNIQUE)",
                 "CREATE TABLE items (itemID INTEGER PRIMARY KEY, itemTypeID INT NOT NULL, dateAdded TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, "
                 "dateModified TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, clientDateModified TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, "
                 "libraryID INT NOT NULL, key TEXT NOT NULL, UNIQUE (libraryID, key))",
                 "CREATE TABLE itemDataValues (valueID INTEGER PRIMARY KEY, value UNIQUE)",
                 "CREATE TABLE itemData (itemID INT, fieldID INT, valueID, PRIMARY KEY (itemID, fieldID))",
                 "CREATE TABLE itemNotes (itemID INTEGER PRIMARY KEY, parentItemID INT, note TEXT, title TEXT)",
                 "CREATE TABLE itemAttachments (itemID INTEGER PRIMARY KEY, parentItemID INT, linkMode INT, contentType TEXT, path TEXT)",
                 "CREATE TABLE tags (tagID INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE)",
                 "CREATE TABLE itemTags (itemID INT NOT NULL, tagID INT NOT NULL, type INT NOT NULL, PRIMARY KEY (itemID, tagID))",
                 "CREATE TABLE creatorTypes (creatorTypeID INTEGER PRIMARY KEY, creatorType TEXT)",
                 "INSERT INTO creatorTypes VALUES (1, 'author')",
                 "CREATE TABLE creators (creatorID INTEGER PRIMARY KEY, firstName TEXT, lastName TEXT, fieldMode INT)",
                 "CREATE TABLE itemCreators (itemID INT NOT NULL, creatorID INT NOT NULL, creatorTypeID INT NOT NULL DEFAULT 1, "
                 "orderIndex INT NOT NULL DEFAULT 0, PRIMARY KEY (itemID, creatorID, creatorTypeID, orderIndex))",
                 "CREATE TABLE collections (collectionID INTEGER PRIMARY KEY, collectionName TEXT NOT NULL)",
                 "CREATE TABLE collectionItems (collectionID INT NOT NULL, itemID INT NOT NULL, PRIMARY KEY (collectionID, itemID))",
                 "CREATE TABLE groups (groupID INTEGER PRIMARY KEY, libraryID INT NOT NULL UNIQUE)",
                 "CREATE TABLE feedItems (itemID INTEGER PRIMARY KEY)",
                 "CREATE TABLE deletedItems (itemID INTEGER PRIMARY KEY, dateDeleted DEFAULT CURRENT_TIMESTAMP NOT NULL)",
             })
            exec(QString::fromLatin1(sql));
    }

    ~ZoteroDb()
    {
        m_db.close();
        m_db = {};
        QSqlDatabase::removeDatabase(m_name);
    }

    Q_DISABLE_COPY_MOVE(ZoteroDb)

    static QString utc(const int secondsFromNow = 0)
    {
        return QDateTime::currentDateTimeUtc().addSecs(secondsFromNow).toString(QStringLiteral("yyyy-MM-dd HH:mm:ss"));
    }

    /** Zotero sets clientDateModified on every save, dateModified may be older, e.g. for synced items. */
    int addItem(const QString &key, const QString &dateModified = utc(), const Type type = Article)
    {
        return exec(QStringLiteral("INSERT INTO items (itemTypeID, dateModified, clientDateModified, libraryID, key) VALUES (?, ?, ?, 1, ?)"),
                    {type, dateModified, utc(), key});
    }

    void setField(const int item, const QString &field, const QVariant &value)
    {
        exec(QStringLiteral("INSERT OR IGNORE INTO fields (fieldName) VALUES (?)"), {field});
        exec(QStringLiteral("INSERT OR IGNORE INTO itemDataValues (value) VALUES (?)"), {value});
        exec(QStringLiteral("INSERT INTO itemData VALUES (?, (SELECT fieldID FROM fields WHERE fieldName = ?), (SELECT valueID FROM itemDataValues WHERE value = ?))"),
             {item, field, value});
    }

    int addArticle(const QString &key, const QString &title, const QString &dateModified = utc())
    {
        const int item = addItem(key, dateModified);
        setField(item, QStringLiteral("title"), title);
        return item;
    }

    void addAuthor(const int item, const QString &first, const QString &last, const int order)
    {
        const int creator = exec(QStringLiteral("INSERT INTO creators (firstName, lastName) VALUES (?, ?)"), {first, last});
        exec(QStringLiteral("INSERT INTO itemCreators VALUES (?, ?, 1, ?)"), {item, creator, order});
    }

    int addAttachment(const int parent, const QString &key, const QVariant &path, const QString &contentType = QStringLiteral("application/pdf"))
    {
        const int item = addItem(key, utc(), AttachmentType);
        exec(QStringLiteral("INSERT INTO itemAttachments VALUES (?, ?, 1, ?, ?)"), {item, parent, contentType, path});
        return item;
    }

    void addNote(const int parent, const QString &key, const QString &note)
    {
        exec(QStringLiteral("INSERT INTO itemNotes VALUES (?, ?, ?, '')"), {addItem(key, utc(), NoteType), parent, note});
    }

    void addTag(const int item, const QString &tag)
    {
        exec(QStringLiteral("INSERT INTO itemTags VALUES (?, ?, 0)"), {item, exec(QStringLiteral("INSERT INTO tags (name) VALUES (?)"), {tag})});
    }

    /** Like Zotero, this only touches clientDateModified */
    void addToCollection(const int item, const QString &name)
    {
        exec(QStringLiteral("INSERT INTO collectionItems VALUES (?, ?)"),
             {exec(QStringLiteral("INSERT INTO collections (collectionName) VALUES (?)"), {name}), item});
        touch(item);
    }

    void trash(const int item)
    {
        exec(QStringLiteral("INSERT INTO deletedItems (itemID) VALUES (?)"), {item});
        touch(item);
    }

    void touch(const int item) { exec(QStringLiteral("UPDATE items SET clientDateModified = ? WHERE itemID = ?"), {utc(), item}); }

    int exec(const QString &sql, const QVariantList &values = {})
    {
        QSqlQuery query(m_db);
        query.prepare(sql);
        for (const auto &value : values)
            query.addBindValue(value);
        if (!query.exec())
            qFatal("%s: %s", qPrintable(sql), qPrintable(query.lastError().text()));
        return query.lastInsertId().toInt();
    }

private:
    const QString m_name;
    QSqlDatabase m_db;
};
