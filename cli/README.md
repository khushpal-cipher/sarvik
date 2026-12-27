# Command line

Python 3.9 or newer, no other packages. From this repository, one command installs it:

    uv tool install ./cli

or `pipx install ./cli`. Then run `login`, `doctor`, `models`, `usage` or `setup`; `--help` lists everything.

Tests, from the repository root: `python3 -m unittest discover -s cli/tests`
