#!/usr/bin/env python3
"""Opt-in encrypted logical archive for Arnite application schemas; no restore target."""
import argparse
import configparser
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import tempfile


SCHEMAS = ("public", "arnite_private", "arnite_newsletter")


class RecoveryError(Exception):
    """Actionable local recovery failure."""


def need_program(name):
    path = shutil.which(name)
    if path is None:
        raise RecoveryError(f"Missing required program: {name}.")
    return path


def owner_file(name):
    """Check settings/identity paths, without ever reading the identity's contents."""
    path = Path(name).expanduser()
    info = path.stat(follow_symlinks=False)
    if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid()
            or info.st_mode & 0o077):
        raise RecoveryError("Use an owner-only regular file, not a symlink.")
    return path.resolve(strict=True)


def connection_env(service, service_file, pass_file):
    if re.fullmatch(r"[a-z][a-z0-9_-]{0,63}", service, re.ASCII) is None:
        raise RecoveryError("Use a named libpq service, never a database URL.")
    config = configparser.ConfigParser(interpolation=None, delimiters=("=",))
    config.read_string(service_file.read_text(encoding="utf-8"))
    # libpq's service file plus password file are the only inputs used. No
    # inherited PG* variables can redirect a job to a different database.
    if service not in config or config.defaults():
        raise RecoveryError("Name an explicit service in the private service file.")
    entry = config[service]
    if set(entry) - {"host", "port", "dbname", "user", "sslmode", "sslrootcert", "connect_timeout"}:
        raise RecoveryError("Unexpected libpq service option; keep credentials in the password file.")
    if any(not entry.get(k) for k in ("host", "dbname", "user")):
        raise RecoveryError("Set an explicit database host, name and user.")
    host = entry["host"]
    if host.startswith("/"):
        if "," in host or entry.get("sslmode") not in ("disable", "verify-full"):
            raise RecoveryError("Use one explicit local socket or a verified TLS service.")
    elif (re.fullmatch(r"[A-Za-z0-9.-]+", host) is None or entry.get("sslmode") != "verify-full"
          or not entry.get("sslrootcert")):
        raise RecoveryError("A remote database service needs one hostname and verified TLS.")
    env = {k: v for k, v in os.environ.items() if not k.startswith("PG")}
    env.update({"PGSERVICEFILE": str(service_file), "PGPASSFILE": str(pass_file)})
    return env


def require_hybrid(inspect, archive):
    # age is responsible for parsing the entire header and identifying the
    # encryption mode. Its post-quantum status is a compatibility gate, not
    # proof of archive provenance or authenticated plaintext.
    result = subprocess.run([inspect, "--json", str(archive)], stdout=subprocess.PIPE,
                            stderr=subprocess.DEVNULL, env={**os.environ, "LC_ALL": "C"},
                            text=True, check=False)
    try:
        info = json.loads(result.stdout) if not result.returncode else {}
    except (ValueError, TypeError):
        info = {}
    if (not isinstance(info, dict) or info.get("version") != "age-encryption.org/v1"
            or info.get("postquantum") != "yes" or info.get("armor") is not False
            or info.get("stanza_types") != ["mlkem768x25519"]):
        raise RecoveryError("Archive does not have the required native hybrid post-quantum encryption.")


def check_pq_recipient(recipient):
    # Only one native hybrid X25519/ML-KEM-768 recipient. age itself validates
    # the Bech32 checksum, key length and key material, not this syntax guard.
    if re.fullmatch(r"age1pq1[023456789acdefghjklmnpqrstuvwxyz]{1952}", recipient) is None:
        raise RecoveryError("Supply one native age1pq1 hybrid post-quantum public recipient.")


def backup(args):
    pg_dump, age = need_program("pg_dump"), need_program("age")
    recipient = args.recipient.strip()
    check_pq_recipient(recipient)
    inspect = need_program("age-inspect")
    service_file, pass_file = owner_file(args.service_file), owner_file(args.pass_file)
    env = connection_env(args.service, service_file, pass_file)
    output = Path(args.output).expanduser()
    if output.suffixes[-2:] != [".dump", ".age"]:
        raise RecoveryError("Choose a new encrypted file ending in .dump.age.")
    if output.exists() or output.is_symlink():
        raise RecoveryError("Backup already exists; choose a new dated filename.")
    cmd = [pg_dump, "--dbname=service=" + args.service, "--format=custom",
           "--no-owner", "--no-password", "--strict-names", "--lock-wait-timeout=5s",
           *(f"--schema={schema}" for schema in SCHEMAS)]
    # Restrict writer defaults and publish only after both commands succeed.
    # A previously interrupted run can leave only unreadable ciphertext in a
    # dot-prefixed private directory, never a SQL plaintext archive.
    with tempfile.TemporaryDirectory(prefix=".arnite-seal-", dir=output.parent) as scratch:
        staged = Path(scratch) / "snapshot.dump.age"
        with staged.open("xb") as sealed:
            with subprocess.Popen(cmd, env=env, stdout=subprocess.PIPE) as dump:
                try:
                    with subprocess.Popen([age, "-e", "-r", recipient], stdin=dump.stdout,
                                          stdout=sealed) as encrypt:
                        dump.stdout.close()
                        enc_status = encrypt.wait()
                except BaseException:
                    if dump.poll() is None:
                        dump.terminate()
                    raise
                dump_status = dump.wait()
            if dump_status or enc_status or not sealed.tell():
                raise RecoveryError("Archive not published; database export or encryption failed.")
            sealed.flush()
            os.fsync(sealed.fileno())
        require_hybrid(inspect, staged)
        os.chmod(staged, 0o600)
        # Atomic no-clobber publish on a local filesystem that supports hardlinks.
        os.link(staged, output)
    print("Encrypted application-schema archive saved. It is not a full-project backup.")


def verify(args):
    age, restore = need_program("age"), need_program("pg_restore")
    identity = owner_file(args.identity_file)
    archive = Path(args.archive).resolve(strict=True)
    if not args.allow_legacy_recovery:
        require_hybrid(need_program("age-inspect"), archive)
    # Authenticating the *whole* ciphertext needs two readers: pg_restore --list
    # can stop early. A trusted, encrypted scratch volume holds a 0600 temporary
    # plaintext archive until both phases complete. Never run this in GitHub CI
    # or a synced/cloud folder with a production archive.
    if not args.encrypted_scratch:
        raise RecoveryError("Confirm that scratch storage is local, encrypted and not synced.")
    scratch = Path(args.scratch).expanduser().resolve(strict=True)
    if not scratch.is_dir():
        raise RecoveryError("Provide an existing scratch directory.")
    with tempfile.TemporaryDirectory(prefix=".arnite-verify-", dir=scratch) as tmp:
        plain = Path(tmp) / "snapshot.dump"
        with plain.open("xb") as sink:
            result = subprocess.run([age, "-d", "-i", str(identity), str(archive)],
                                    stdout=sink, check=False)
            if result.returncode or not sink.tell():
                raise RecoveryError("Could not authenticate or decrypt the whole archive.")
        env = {k: v for k, v in os.environ.items() if not k.startswith("PG")}
        result = subprocess.run([restore, "--list", str(plain)], env=env,
                                stdout=subprocess.DEVNULL, check=False)
        if result.returncode:
            raise RecoveryError("Decrypted file is not a readable PostgreSQL archive.")
    if args.allow_legacy_recovery:
        print("Legacy recovery compatibility enabled; no post-quantum guarantee.")
    print("Ciphertext authenticated and PostgreSQL archive opened; no database was restored.")


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_subparsers(dest="mode", required=True)
    p = modes.add_parser("backup")
    p.add_argument("--service", required=True)
    p.add_argument("--service-file", required=True)
    p.add_argument("--pass-file", required=True)
    p.add_argument("--recipient", required=True)
    p.add_argument("--output", required=True)
    p.set_defaults(run=backup)
    p = modes.add_parser("verify")
    p.add_argument("--identity-file", required=True)
    p.add_argument("--archive", required=True)
    p.add_argument("--scratch", required=True)
    p.add_argument("--encrypted-scratch", action="store_true")
    p.add_argument("--allow-legacy-recovery", action="store_true",
                   help="Verify an existing classical archive; never permits classical exports.")
    p.set_defaults(run=verify)
    args = parser.parse_args()
    try:
        args.run(args)
    except RecoveryError as e:
        print(f"Recovery check failed: {e}", file=sys.stderr)
        return 1
    except (OSError, UnicodeError, configparser.Error):
        print("Recovery check failed: local filesystem, configuration or tool error.", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
