# Holdout tests

Tests in this folder judge factory writer branches. A `factory/*` branch that
changes anything here fails the `Factory protected paths` check, which reads
its rule from the base commit.

This repository is public, so these tests protect integrity, not secrecy: a
writer can read them but cannot change them.

Disposable factory protected-path verification fixture.
