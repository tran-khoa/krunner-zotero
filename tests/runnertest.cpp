#include <KConfigGroup>
#include <KPluginMetaData>
#include <KRunner/RunnerContext>
#include <KSharedConfig>
#include <QJsonObject>
#include <QStandardPaths>
#include <QTemporaryDir>
#include <QTest>

#include <cmath>

#include "krunner_zotero.h"
#include "zoterodb.h"

using namespace Qt::StringLiterals;

class RunnerTest : public QObject
{
    Q_OBJECT

    std::unique_ptr<QTemporaryDir> m_dir;
    std::unique_ptr<ZoteroDb> m_db;
    std::unique_ptr<ZoteroRunner> m_runner;

    [[nodiscard]] QList<KRunner::QueryMatch> match(const QString &query) const
    {
        Index(m_dir->filePath(u"index.sqlite"_s), Zotero(m_dir->filePath(u"zotero.sqlite"_s))).setup();
        KRunner::RunnerContext context;
        context.setQuery(query);
        m_runner->match(context);
        return context.matches();
    }

private Q_SLOTS:
    void initTestCase() { QStandardPaths::setTestModeEnabled(true); }

    void init()
    {
        m_dir = std::make_unique<QTemporaryDir>();
        m_db = std::make_unique<ZoteroDb>(m_dir->filePath(u"zotero.sqlite"_s));
        m_runner = std::make_unique<ZoteroRunner>(nullptr, KPluginMetaData(QJsonObject(), u"krunner_zotero"_s));
        auto config = KSharedConfig::openConfig(u"krunnerrc"_s)->group(u"Runners"_s).group(u"krunner_zotero"_s);
        config.writeEntry("zoteroPath", m_dir->filePath(u"zotero.sqlite"_s));
        config.writeEntry("dbPath", m_dir->filePath(u"index.sqlite"_s));
        m_runner->reloadConfiguration();
    }

    void cleanup()
    {
        m_runner.reset();
        m_db.reset();
        m_dir.reset();
    }

    void showsTitleAuthorAndYear()
    {
        const int item = m_db->addArticle(u"AAAA1111"_s, u"Continual Learning"_s);
        m_db->addAuthor(item, u"Iman"_s, u"Mirzadeh"_s, 0);
        m_db->setField(item, u"date"_s, u"2022-02-01 2022-02-01"_s);
        const auto matches = match(u"continual"_s);
        QCOMPARE(matches.size(), 1);
        QCOMPARE(matches[0].text(), u"<b>Continual Learning</b><br><i>Iman Mirzadeh (2022)</i>"_s);
    }

    void itemWithoutTitle()
    {
        m_db->addAuthor(m_db->addItem(u"AAAA1111"_s), u"Iman"_s, u"Mirzadeh"_s, 0);
        QCOMPARE(match(u"Mirzadeh"_s).size(), 1);
    }

    // Zotero has other names for the title of some item types
    void legalCase()
    {
        m_db->setField(m_db->addItem(u"AAAA1111"_s, ZoteroDb::utc(), ZoteroDb::Case), u"caseName"_s, u"Marbury v. Madison"_s);
        const auto matches = match(u"Marbury"_s);
        QCOMPARE(matches.size(), 1);
        QVERIFY(matches[0].text().contains(u"Marbury v. Madison"_s));
    }

    void titleIsEscaped()
    {
        m_db->addArticle(u"AAAA1111"_s, u"Learning when a<b & c in <i>E. coli</i> <img src=x>"_s);
        const auto matches = match(u"Learning"_s);
        QCOMPARE(matches.size(), 1);
        QVERIFY2(matches[0].text().startsWith(u"<b>Learning when a&lt;b &amp; c in <i>E. coli</i> &lt;img src=x&gt;</b>"_s), qPrintable(matches[0].text()));
    }

    void relevance_data()
    {
        QTest::addColumn<QString>("query");
        QTest::addColumn<int>("count");
        QTest::newRow("several") << u"learning"_s << 3;
        QTest::newRow("only by key") << u"AAAA1111"_s << 1;
        QTest::newRow("none") << u"nothing"_s << 0;
    }

    void relevance()
    {
        QFETCH(QString, query);
        QFETCH(int, count);
        m_db->addArticle(u"AAAA1111"_s, u"Learning"_s);
        m_db->addArticle(u"BBBB2222"_s, u"Learning to do many other things with a long title"_s);
        m_db->addTag(m_db->addArticle(u"CCCC3333"_s, u"Paper"_s), u"learning"_s);
        const auto matches = match(query);
        QCOMPARE(matches.size(), count);
        for (const auto &m : matches)
            QVERIFY2(std::isfinite(m.relevance()) && m.relevance() > 0 && m.relevance() <= 1, qPrintable(QString::number(m.relevance())));
    }
};

QTEST_MAIN(RunnerTest)

#include "runnertest.moc"
