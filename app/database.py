from __future__ import annotations

from contextlib import contextmanager

from filelock import FileLock, Timeout
from sqlalchemy import text

from sqlalchemy import create_engine, event
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from . import config

config.DATA_DIR.mkdir(parents=True, exist_ok=True)

connect_args = {}
if config.DATABASE_URL.startswith("sqlite"):
    connect_args = {"check_same_thread": False, "timeout": 30}

engine = create_engine(
    config.DATABASE_URL,
    echo=config.SQL_ECHO,
    connect_args=connect_args,
    pool_pre_ping=True,
    future=True,
)

if config.DATABASE_URL.startswith("sqlite"):
    @event.listens_for(engine, "connect")
    def _sqlite_pragma(dbapi_connection, _):
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.execute("PRAGMA busy_timeout=30000")
        cursor.execute("PRAGMA journal_mode=WAL")
        cursor.close()


class Base(DeclarativeBase):
    pass


SessionLocal = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False, class_=Session)


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def init_db() -> None:
    from alembic import command
    from alembic.config import Config
    command.upgrade(Config(str(config.BASE_DIR / "alembic.ini")), "head")


def lock_writes(db: Session):
    """Serialize critical order transitions until commit or rollback, across workers."""
    conn = db.connection()
    if conn.dialect.name == "sqlite":
        if not conn.connection.driver_connection.in_transaction:
            conn.exec_driver_sql("BEGIN IMMEDIATE")
    else:
        conn.execute(text("SELECT pg_advisory_xact_lock(7412002)"))


@contextmanager
def singleton(name: str, wait=False):
    """Session-level locks survive the job's intermediate commits."""
    if engine.dialect.name == "sqlite":
        path = engine.url.database or "canteen"
        lock = FileLock(f"{path}.{name}.lock")
        try:
            lock.acquire(timeout=60 if wait else 0)
        except Timeout:
            yield False
            return
        try:
            yield True
        finally:
            lock.release()
    else:
        with engine.connect() as conn:
            fn = "pg_advisory_lock" if wait else "pg_try_advisory_lock"
            acquired = conn.scalar(text(f"SELECT {fn}(hashtext(:key))"), {"key": name})
            try:
                yield wait or acquired
            finally:
                if wait or acquired:
                    conn.execute(text("SELECT pg_advisory_unlock(hashtext(:key))"), {"key": name})
