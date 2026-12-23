"""The three Unix commands the office reads transcripts with, for Windows."""
import glob
import os
import sys
import time


def run(args):
    command, rest = args[0], args[1:]
    if command == 'find':
        top, name = rest[0], rest[rest.index('-name') + 1]
        deep = ['*', ''] if '-maxdepth' in rest else ['']
        for part in deep:
            for path in glob.glob(os.path.join(glob.escape(top), part, name)):
                if '-mmin' not in rest or time.time() - os.path.getmtime(path) < 60 * -int(rest[rest.index('-mmin') + 1]):
                    sys.stdout.write(path.replace(os.sep, '/') + '\n')
        return
    with open(rest[-1], 'rb') as file:
        if command == 'tail':
            file.seek(max(0, os.path.getsize(rest[-1]) - int(rest[1])))
            data = file.read()
        else:
            data = file.readline()
    sys.stdout.buffer.write(data)


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8', newline='')
    run(sys.argv[1:])
