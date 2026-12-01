import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const dataDir = path.resolve(process.cwd(), 'data')
if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true })
}

const dbPath = path.join(dataDir, 'traffic.db')
export const db = new DatabaseSync(dbPath)

export function initDatabase() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS corridors (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      lat REAL NOT NULL,
      lon REAL NOT NULL,
      geometry_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS traffic_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      corridor_id TEXT NOT NULL,
      timestamp TEXT NOT NULL,
      current_speed REAL NOT NULL,
      free_flow_speed REAL NOT NULL,
      confidence REAL NOT NULL
    );

    CREATE TABLE IF NOT EXISTS weather_logs (
      timestamp TEXT PRIMARY KEY,
      temp_c REAL NOT NULL,
      rain_mm REAL NOT NULL,
      weather_code INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS api_usage_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      timestamp TEXT NOT NULL,
      month TEXT NOT NULL,
      day TEXT NOT NULL,
      calls_count INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_traffic_timestamp ON traffic_logs(timestamp);
    CREATE INDEX IF NOT EXISTS idx_traffic_corridor_ts ON traffic_logs(corridor_id, timestamp);
    CREATE INDEX IF NOT EXISTS idx_api_usage_month ON api_usage_logs(month);
    CREATE INDEX IF NOT EXISTS idx_api_usage_day ON api_usage_logs(day);
  `)
}
