#!/bin/sh
# Runs events.py with the first Python 3 that works. Windows installs name it python3, python or py,
# and a python3 that only opens the Store exits with an error.
for py in python3 python 'py -3'; do
  $py -I -c 'import sys;assert sys.version_info[0]==3' >/dev/null 2>&1 && exec $py -I "$(dirname "$0")/events.py" "$@"
done
echo 'Python 3 was not found' >&2
exit 127
