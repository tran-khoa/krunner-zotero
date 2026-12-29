#pragma once
#include <zotero.h>

#include <utility>

Q_DECLARE_LOGGING_CATEGORY(KRunnerZoteroIndex)


class Index
{
public:
    Index(QString dbIndexPath, const Zotero& zotero): m_dbIndexPath(std::move(dbIndexPath)),
                                                      m_zotero(zotero)
    {
    }

    [[nodiscard]] std::vector<std::pair<ZoteroItem, float>> search(QString&& needle) const;
    /** Creates the index if it is missing, outdated or damaged. Returns true if it was (re-)created. */
    bool setup() const;
    /** Brings the index up to date if the Zotero database has changed */
    void update() const;

private:
    const QString m_dbIndexPath;
    const Zotero m_zotero;
};
