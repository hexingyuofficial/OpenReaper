#!/bin/zsh
set -eu
cd "${0:A:h}"
export PATH="$PWD/bin:/usr/bin:/bin:/usr/sbin:/sbin"
exec ./bin/node studio/install.mjs
