#!/bin/sh
# 札幌用のページ（sapporo/）を、渋谷用の index.html / staff.html から作り直す: sh make-sapporo.sh
cd "$(dirname "$0")" && mkdir -p sapporo
for f in index.html staff.html reception.html admin.html; do
  sed -e 's#href="style.css"#href="../style.css"#' -e 's#src="logo.png"#src="../logo.png"#g' \
      -e 's#<script src="core.js"></script>#<script>var CASA_STORE = "sapporo";</script>\
<script src="../core.js"></script>#' -e 's#<script src="config.js"></script>#<script src="../config.js"></script>#' $f > sapporo/$f
done
