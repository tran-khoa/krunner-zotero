#include "zotero.h"
#include <QFile>
#include <QFileInfo>
#include <QSqlError>
#include <QSqlQuery>
#include <stdexcept>

Q_LOGGING_CATEGORY(KRunnerZoteroZotero, "krunner-zotero/zotero")

namespace ZoteroSQL
{
const auto query = QStringLiteral(R"(
        WITH _Authors AS (SELECT itemCreators.itemID as parentID,
                                 trim(ifnull(creators.firstName, '') || ' ' || ifnull(creators.lastName, '')) as author
                          FROM creators
                                   LEFT JOIN itemCreators ON creators.creatorID = itemCreators.creatorID
                                   LEFT JOIN creatorTypes ON itemCreators.creatorTypeID = creatorTypes.creatorTypeID
                          ORDER BY itemCreators.orderIndex ASC),
             _ItemAuthors AS (SELECT parentID,
                                     json_group_array(author) as authors
                              FROM _Authors
                              GROUP BY parentID),
             _ItemMeta AS (SELECT itemData.itemID as parentID,
                                  json_group_object(
                                          ifnull(fields.fieldName, 'unknown'), itemDataValues.value
                                  )               as meta
                           FROM itemData
                                    LEFT JOIN fields ON itemData.fieldID = fields.fieldID
                                    LEFT JOIN itemDataValues ON itemData.valueID = itemDataValues.valueID
                           GROUP BY itemData.itemID),
             _Attachments AS (SELECT itemAttachments.itemID       AS itemID,
                                    itemAttachments.parentItemID AS parentID,
                                     items.key                    AS key,
                                     itemAttachments.path         AS path,
                                     itemAttachments.contentType  AS contentType,
                                     json_group_object(
                                             ifnull(fields.fieldName, 'unknown'), itemDataValues.value
                                     )                            AS meta
                              FROM itemAttachments
                                       LEFT JOIN items ON itemAttachments.itemID = items.itemID
                                       LEFT JOIN itemData ON items.itemID = itemData.itemID
                                       LEFT JOIN fields ON itemData.fieldID = fields.fieldID
                                       LEFT JOIN itemDataValues ON itemData.valueID = itemDataValues.valueID
                              GROUP BY itemAttachments.itemID),
             _ItemAttachments AS (SELECT parentID,
                                         json_group_array(
                                                 json_patch(
                                                         json_object(
                                                                 'path', path, 'contentType', contentType, 'key', key
                                                         ),
                                                         meta
                                                 )
                                         ) AS attachment_list
                                  from _Attachments
                                  WHERE (path is NOT NULL and contentType is NOT NULL and key is NOT NULL)
                                    AND itemID NOT IN (SELECT itemID FROM deletedItems)
                                  GROUP BY _Attachments.parentID),
             _ItemCollections AS (SELECT collectionItems.itemID                       AS parentID,
                                         json_group_array(collections.collectionName) AS collections
                                  FROM collections
                                           LEFT JOIN collectionItems ON collections.collectionID = collectionItems.collectionID
                                  GROUP BY collectionItems.itemID),
             _ItemNotes AS (SELECT itemNotes.parentItemID           AS parentID,
                                   json_group_array(itemNotes.note) AS note
                            FROM itemNotes
                            WHERE itemNotes.itemID NOT IN (SELECT itemID FROM deletedItems)
                            GROUP BY itemNotes.parentItemID),
             _ItemTags AS (SELECT itemTags.itemID AS parentID, json_group_array(tags.name) AS tags
                           FROM tags
                                    LEFT JOIN itemTags ON tags.tagID = itemTags.tagID
                           GROUP BY itemTags.itemID)
        SELECT items.itemID                                     AS id,
               items.dateModified                               AS modified,
               items.key                                        AS key,
               coalesce(groups.groupID, 0)                      AS groupID,
               coalesce(_ItemAttachments.attachment_list, '[]') AS attachments,
               coalesce(_ItemCollections.collections, '[]')     AS collections,
               coalesce(_ItemMeta.meta, '{}')                   AS meta,
               coalesce(_ItemAuthors.authors, '[]')             AS authors,
               coalesce(_ItemNotes.note, '[]')                  AS note,
               coalesce(_ItemTags.tags, '[]')                   AS tags
        FROM items
                 LEFT JOIN itemTypes ON items.itemTypeID = itemTypes.itemTypeID
                 LEFT JOIN deletedItems ON items.itemID = deletedItems.itemID
                 LEFT JOIN groups ON items.libraryID = groups.libraryID
                 LEFT JOIN _ItemMeta ON items.itemID = _ItemMeta.parentID
                 LEFT JOIN _ItemAttachments ON items.itemID = _ItemAttachments.parentID
                 LEFT JOIN _ItemCollections ON items.itemID = _ItemCollections.parentID
                 LEFT JOIN _ItemAuthors ON items.itemID = _ItemAuthors.parentID
                 LEFT JOIN _ItemNotes ON items.itemID = _ItemNotes.parentID
                 LEFT JOIN _ItemTags ON items.itemID = _ItemTags.parentID
        WHERE itemTypes.typeName NOT IN ('attachment', 'annotation', 'note')
          AND deletedItems.dateDeleted IS NULL
          AND items.itemID NOT IN (SELECT itemID FROM feedItems)
        )");
} // namespace ZoteroSQL

namespace
{
// Zotero >= 10 keeps recent changes in the write-ahead log (-wal), older versions use a rollback journal
const std::array fileSuffixes = {QString(), QStringLiteral("-wal"), QStringLiteral("-journal")};

// Values are not necessarily strings, as the column in Zotero's database has no type
std::string toString(const json &value)
{
    if (value.is_null())
        return {};
    return value.is_string() ? value.get<std::string>() : value.dump();
}

std::vector<std::string> toStrings(const json &array)
{
    std::vector<std::string> strings;
    for (const auto &value : array)
        strings.push_back(toString(value));
    return strings;
}

ZoteroItem toItem(const QSqlQuery &query)
{
    const auto text = [&query](const QString &column) { return query.value(column).toString().toStdString(); };
    ZoteroItem item{.id = query.value(QStringLiteral("id")).toInt(),
                    .key = text(QStringLiteral("key")),
                    .modified = text(QStringLiteral("modified")),
                    .groupID = query.value(QStringLiteral("groupID")).toInt(),
                    .collections = toStrings(json::parse(text(QStringLiteral("collections")))),
                    .note = toStrings(json::parse(text(QStringLiteral("note")))),
                    .tags = toStrings(json::parse(text(QStringLiteral("tags")))),
                    .authors = toStrings(json::parse(text(QStringLiteral("authors"))))};
    const auto meta = json::parse(text(QStringLiteral("meta")));
    for (const auto &[field, value] : meta.items())
        item.meta[field] = toString(value);
    const auto attachments = json::parse(text(QStringLiteral("attachments")));
    for (const auto &attachment : attachments) {
        const auto field = [&attachment](const char *name) { return toString(attachment.value(name, json())); };
        item.attachments.push_back({.key = field("key"),
                                    .path = field("path"),
                                    .title = field("title"),
                                    .url = field("url"),
                                    .contentType = field("contentType")});
    }
    return item;
}
} // namespace

QString Zotero::state() const
{
    QString state = m_dbPath;
    for (const auto &suffix : fileSuffixes) {
        const QFileInfo file(m_dbPath + suffix);
        state += file.exists() ? QStringLiteral("|%1,%2").arg(file.size()).arg(file.lastModified().toMSecsSinceEpoch()) : QStringLiteral("|");
    }
    return state;
}

std::unique_ptr<ZoteroSnapshot> Zotero::snapshot() const
{
    if (!QFile::exists(m_dbPath)) {
        qCWarning(KRunnerZoteroZotero) << "No Zotero database at" << m_dbPath;
        return nullptr;
    }
    // If Zotero writes while the files are copied, the copy may be inconsistent
    for (int attempt = 0; attempt < 3; ++attempt) {
        auto dir = std::make_unique<QTemporaryDir>();
        const auto copyPath = dir->filePath(QStringLiteral("zotero.sqlite"));
        const auto stateBefore = state();
        bool copied = dir->isValid();
        for (const auto &suffix : fileSuffixes)
            copied = copied && (!QFile::exists(m_dbPath + suffix) || QFile::copy(m_dbPath + suffix, copyPath + suffix));
        if (copied && state() == stateBefore)
            return std::unique_ptr<ZoteroSnapshot>(new ZoteroSnapshot(std::move(dir), copyPath, stateBefore));
    }
    qCWarning(KRunnerZoteroZotero) << "Failed to copy the Zotero database, it is being written to or the disk is full";
    return nullptr;
}

std::generator<const ZoteroItem &&> ZoteroSnapshot::items()
{
    QSqlQuery query(m_connection.db());
    query.setForwardOnly(true);
    if (!query.exec(ZoteroSQL::query))
        throw std::runtime_error("Failed to query items: " + query.lastError().text().toStdString());

    while (query.next()) {
        std::optional<ZoteroItem> item;
        try {
            item = toItem(query);
        } catch (const json::exception &e) {
            qCWarning(KRunnerZoteroZotero) << "Skipping unreadable item" << query.value(QStringLiteral("key")).toString() << e.what();
        }
        if (item)
            co_yield std::move(*item);
    }
    if (query.lastError().isValid())
        throw std::runtime_error("Failed to read items: " + query.lastError().text().toStdString());
}
