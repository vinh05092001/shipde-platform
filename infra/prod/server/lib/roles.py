"""Run under postgres peer authentication. Input contains only the three role passwords."""
import json
import sys

import psycopg2
from psycopg2 import sql
from psycopg2.extensions import encrypt_password

passwords = json.load(sys.stdin)
connection = psycopg2.connect(dbname="postgres")
connection.autocommit = True
with connection.cursor() as cur:
    for suffix in ("api", "worker", "migrate", "readonly"):
        name = "shipde_" + suffix
        ident = sql.Identifier(name)
        cur.execute("SELECT rolpassword IS NOT NULL, rolsuper OR rolcreaterole OR rolcreatedb "
                    "OR rolreplication OR rolbypassrls FROM pg_authid WHERE rolname=%s", (name,))
        existing = cur.fetchone()
        if existing and existing[1]:
            sys.exit("Kiểm tra quyền của " + name)
        if existing is None:
            cur.execute(sql.SQL("CREATE ROLE {} {}").format(
                ident, sql.SQL("NOLOGIN" if suffix == "readonly" else "LOGIN")))
        if suffix != "readonly" and not (existing and existing[0]):
            verifier = encrypt_password(passwords[suffix], name, connection, "scram-sha-256")
            cur.execute(sql.SQL("ALTER ROLE {} PASSWORD %s").format(ident), (verifier,))
    cur.execute("SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname='shipde'")
    owner = cur.fetchone()
    if owner is None:
        cur.execute("CREATE DATABASE shipde OWNER shipde_migrate")
    elif owner[0] != "shipde_migrate":
        sys.exit("Cần kiểm tra chủ sở hữu database shipde hiện có.")
for suffix, password in passwords.items():
    with psycopg2.connect(dbname="shipde", user="shipde_" + suffix, password=password,
                          host="127.0.0.1", port=5432):
        pass
