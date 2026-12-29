#pragma once

#include <QSqlDatabase>
#include <QString>
#include <QUuid>

/** A SQLite connection that is closed and unregistered at the end of its scope. Queries have to be destroyed first. */
class Connection
{
public:
    explicit Connection(const QString &path, const QString &options = {}) : m_name(QUuid::createUuid().toString())
    {
        m_db = QSqlDatabase::addDatabase(QStringLiteral("QSQLITE"), m_name);
        m_db.setDatabaseName(path);
        m_db.setConnectOptions(options);
        m_db.open();
    }

    ~Connection()
    {
        m_db.close();
        m_db = {};
        QSqlDatabase::removeDatabase(m_name);
    }

    Q_DISABLE_COPY_MOVE(Connection)

    QSqlDatabase &db() { return m_db; }

private:
    const QString m_name;
    QSqlDatabase m_db;
};
