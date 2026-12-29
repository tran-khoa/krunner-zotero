#include "krunner_zotero.h"

#include <KConfigGroup>
#include <KIO/OpenUrlJob>
#include <QDir>
#include <QStandardPaths>
#include <QString>
#include <algorithm>
#include <index.h>

Q_LOGGING_CATEGORY(KRunnerZotero, "krunner-zotero")

namespace
{
/** Escapes everything but the formatting that Zotero supports in titles */
QString toRichText(const QString &title)
{
    static const QRegularExpression formatting(QStringLiteral("&lt;(/?(?:i|b|sub|sup))&gt;"));
    return title.toHtmlEscaped().replace(formatting, QStringLiteral("<\\1>"));
}
} // namespace

void ZoteroRunner::init()
{
    reloadConfiguration();
    this->setMinLetterCount(3);
    const Zotero zotero(m_zoteroPath);
    const Index index(m_dbPath, zotero);
    // ReSharper disable once CppExpressionWithoutSideEffects
    index.setup();

    connect(this, &AbstractRunner::prepare, this,
            [this]() { Index(m_dbPath, Zotero(m_zoteroPath)).update(); });
}

void ZoteroRunner::match(KRunner::RunnerContext &context)
{
    QList<KRunner::QueryMatch> matches;
    const Zotero zotero(m_zoteroPath);
    const Index index(m_dbPath, zotero);
    const auto results = index.search(context.query());
    for (const auto &[item, score] : results)
    {
        KRunner::QueryMatch match(this);
        const auto title = item.title().isEmpty() ? QStringLiteral("[Untitled]") : toRichText(item.title());
        const auto authors = item.authorSummary().toHtmlEscaped();
        if (item.year().isEmpty()) {
            match.setText(QStringLiteral("<b>%1</b><br><i>%2</i>").arg(title, authors));
        } else {
            match.setText(QStringLiteral("<b>%1</b><br><i>%2 (%3)</i>").arg(title, authors, item.year().toHtmlEscaped()));
        }
        match.setData(QString::fromStdString(json(item).dump()));
        match.setMultiLine(true);
        match.setIconName(QStringLiteral("zotero"));
        // Scores are negative, the best one comes first. They are 0 if only the item key matches.
        const auto best = results.front().second;
        match.setRelevance(best < 0 ? std::clamp(score / best, 0.01f, 1.0f) : 1.0);
        match.setCategoryRelevance(KRunner::QueryMatch::CategoryRelevance::High);
        matches.emplace_back(match);
    }
    context.addMatches(matches);
}

void ZoteroRunner::run(const KRunner::RunnerContext &context, const KRunner::QueryMatch &match)
{
    Q_UNUSED(context);
    const ZoteroItem item = json::parse(match.data().toString().toStdString()).get<ZoteroItem>();
    // ReSharper disable once CppDFAMemoryLeak
    const auto job = new KIO::OpenUrlJob(item.url());
    job->start();
}

void ZoteroRunner::reloadConfiguration()
{
    const KConfigGroup c = config();
    m_zoteroPath = c.readEntry("zoteroPath", QDir::home().filePath(QStringLiteral("Zotero/zotero.sqlite")));
    const QDir KRunnerPath = QStandardPaths::standardLocations(QStandardPaths::AppDataLocation).first();
    if (!KRunnerPath.exists())
        if (!KRunnerPath.mkpath(QStringLiteral(".")))
            qCDebug(KRunnerZotero) << "Failed to create KRunner directory.";
    m_dbPath = c.readEntry("dbPath", KRunnerPath.filePath(QStringLiteral("zotero.sqlite")));
}


K_PLUGIN_CLASS_WITH_JSON(ZoteroRunner, "krunner_zotero.json")

#include "krunner_zotero.moc"
#include "moc_krunner_zotero.cpp"
