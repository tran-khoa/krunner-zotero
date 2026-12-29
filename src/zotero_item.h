#pragma once

#include <QDateTime>
#include <QRegularExpression>
#include <QUrl>
#include <nlohmann/json.hpp>
#include <string>
#include <unordered_map>
#include <vector>

using json = nlohmann::json;
using namespace nlohmann::literals;


const QRegularExpression ZOTERO_DATE_REGEX(QStringLiteral(R"((\d{4})-(\d{2})-(\d{2}).*)"));


struct Attachment
{
    std::string key;
    std::string path; // storage:Mirzadeh2022ArchitectureMattersContinualLearning.pdf
    std::string title; // Preprint PDF
    std::string url; // http://arxiv.org/pdf/2202.00275v1
    std::string contentType; // application/pdf
};

NLOHMANN_DEFINE_TYPE_NON_INTRUSIVE_WITH_DEFAULT(Attachment, key, path, title, url, contentType)


struct ZoteroItem
{
    int id = 0;
    std::string key; // TP6IKMQ6
    std::string modified;
    int groupID = 0; // 0 for the personal library
    std::unordered_map<std::string, std::string> meta = {};

    std::vector<Attachment> attachments = {};
    std::vector<std::string> collections;
    std::vector<std::string> note;
    std::vector<std::string> tags;
    std::vector<std::string> authors;

    [[nodiscard]] QDateTime modifiedDateTime() const
    {
        return QDateTime::fromString(QString::fromStdString(modified), QStringLiteral("yyyy-MM-dd hh:mm:ss"));
    }

    /** Empty if the item has no title */
    [[nodiscard]] QString title() const
    {
        // Zotero names the title differently for legal cases, statutes and e-mails
        for (const auto key : {"title", "caseName", "nameOfAct", "subject"})
        {
            if (const auto it = meta.find(key); it != meta.end())
            {
                return QString::fromStdString(it->second);
            }
        }
        return {};
    }

    /** Opens the first PDF, or shows the item in Zotero if there is none */
    [[nodiscard]] QUrl url() const
    {
        const auto library = groupID ? QStringLiteral("groups/%1").arg(groupID) : QStringLiteral("library");
        for (const auto &attachment : attachments)
        {
            if (attachment.contentType == "application/pdf")
            {
                return QUrl(QStringLiteral("zotero://open-pdf/%1/items/%2").arg(library, QString::fromStdString(attachment.key)));
            }
        }
        return QUrl(QStringLiteral("zotero://select/%1/items/%2").arg(library, QString::fromStdString(key)));
    }

    QString authorSummary() const
    {
        if (authors.empty())
        {
            return {};
        }
        if (authors.size() == 1)
        {
            return QString::fromStdString(authors.front());
        }
        if (authors.size() == 2)
        {
            return QString::fromStdString(authors.front()) + QStringLiteral(" and ") + QString::fromStdString(authors.back());
        }
        return QString::fromStdString(authors.front()) + QStringLiteral(" et al.");
    }

    QString year() const
    {
        for (const auto dateKey : {"dateEnacted", "dateDecided", "filingDate", "issueDate", "date"})
        {
            if (const auto it = meta.find(dateKey); it != meta.end())
            {
                const auto dateValue = QString::fromStdString(it->second);
                const QRegularExpressionMatch match = ZOTERO_DATE_REGEX.match(dateValue);
                const auto year = match.hasMatch() ? match.captured(1) : dateValue.left(4);
                // Dates that Zotero cannot parse are stored as 0000-00-00
                return year == QStringLiteral("0000") ? QString() : year;
            }
        }
        return {};
    }
};
NLOHMANN_DEFINE_TYPE_NON_INTRUSIVE(ZoteroItem, id, key, modified, groupID, meta, attachments, collections, note, tags, authors)
