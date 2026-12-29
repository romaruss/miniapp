from datetime import datetime, timezone

from sqlalchemy import (
    Boolean,
    Column,
    Date,
    DateTime,
    Float,
    Integer,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import DeclarativeBase


class Base(DeclarativeBase):
    pass


class PollenReading(Base):
    __tablename__ = "pollen_readings"
    __table_args__ = (UniqueConstraint("date", "pollen_type", name="uq_date_pollen"),)

    id = Column(Integer, primary_key=True)
    date = Column(Date, nullable=False, index=True)
    pollen_type = Column(String(50), nullable=False)
    value_raw = Column(Float)
    level = Column(Integer)          # 0-5
    level_text = Column(String(20))  # assente ... molto alto
    is_forecast = Column(Boolean, default=False)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    updated_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))


class DiaryEntry(Base):
    __tablename__ = "diary_entries"

    id = Column(Integer, primary_key=True)
    date = Column(Date, nullable=False, unique=True, index=True)
    allergy_level = Column(Integer)       # 1-5
    antihistamine = Column(Boolean, default=False)
    notes = Column(Text)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    updated_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))


class AppSettings(Base):
    __tablename__ = "app_settings"

    key = Column(String(100), primary_key=True)
    value = Column(Text)
    updated_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))
