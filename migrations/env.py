from alembic import context
from app.database import engine, Base
from app import models  # register table definitions


def migrate(connection):
    sqlite = connection.dialect.name == "sqlite"
    if sqlite:
        # SQLite batch DDL rebuilds referenced tables. Check all references before commit.
        connection.exec_driver_sql("PRAGMA foreign_keys=OFF")
        connection.exec_driver_sql("BEGIN IMMEDIATE")
    else:
        connection.exec_driver_sql("SELECT pg_advisory_xact_lock(7412001)")
    context.configure(connection=connection, target_metadata=Base.metadata,
                      render_as_batch=sqlite, compare_type=True)
    try:
        with context.begin_transaction():
            context.run_migrations()
        if sqlite and connection.exec_driver_sql("PRAGMA foreign_key_check").first():
            raise RuntimeError("迁移后存在无效外键")
        connection.commit()
    except Exception:
        connection.rollback()
        raise
    finally:
        if sqlite:
            connection.exec_driver_sql("PRAGMA foreign_keys=ON")
            connection.commit()


with engine.connect() as connection:
    migrate(connection)
