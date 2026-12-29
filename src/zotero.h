#pragma once

#include <QLoggingCategory>
#include <QString>
#include <QTemporaryDir>
#include <generator>
#include <memory>
#include <utility>
#include "connection.h"
#include "zotero_item.h"

Q_DECLARE_LOGGING_CATEGORY(KRunnerZoteroZotero)


/** A private copy of the Zotero database, as Zotero keeps the original locked while it is running. */
class ZoteroSnapshot
{
public:
    /** All items except trashed ones and feeds. Throws std::runtime_error if the database cannot be read. */
    [[nodiscard]] std::generator<const ZoteroItem &&> items();
    /** State of the database files this was copied from, see Zotero::state() */
    [[nodiscard]] const QString &state() const { return m_state; }

private:
    friend class Zotero;
    ZoteroSnapshot(std::unique_ptr<QTemporaryDir> dir, const QString &path, QString state)
        : m_dir(std::move(dir)), m_state(std::move(state)), m_connection(path)
    {
    }

    const std::unique_ptr<QTemporaryDir> m_dir;
    const QString m_state;
    Connection m_connection;
};


class Zotero
{
public:
    explicit Zotero(QString dbPath) : m_dbPath(std::move(dbPath)) {}
    /** Changes whenever Zotero writes to its database */
    [[nodiscard]] QString state() const;
    /** Returns nullptr if there is no database or it could not be copied */
    [[nodiscard]] std::unique_ptr<ZoteroSnapshot> snapshot() const;

private:
    const QString m_dbPath;
};
