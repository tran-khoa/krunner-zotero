#include "zotero.h"
#include <QApplication>
#include <iostream>
using json = nlohmann::json;

int main(int argc, char **argv)
{
    QApplication app(argc, argv);

    Zotero zotero(QStringLiteral("/home/work/zotero_toy.sql"));
    const auto snapshot = zotero.snapshot();
    if (!snapshot)
        return 1;
    for (const auto &&item : snapshot->items()) {
        json j = item;
        std::cout << j << std::endl;
    }
}
