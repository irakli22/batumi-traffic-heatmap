import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'

const SSH_HOST = process.env.PROD_SSH_HOST ?? 'root@2.29.162.178'
const REMOTE_DB = process.env.PROD_DB_PATH ?? '/var/www/batumi-traffic-heatmap/data/traffic.db'
const REMOTE_TMP = '/tmp/batumi-traffic-snapshot.db'

const dataDir = path.resolve(process.cwd(), 'data')
if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true })
}
const localDbPath = path.join(dataDir, 'traffic.db')

console.log(`[DB:PULL] Creating consistent SQLite snapshot on ${SSH_HOST}...`)
const snapshotScript = [
  "const { DatabaseSync } = require('node:sqlite');",
  "const fs = require('node:fs');",
  `try { fs.unlinkSync('${REMOTE_TMP}'); } catch {}`,
  `const db = new DatabaseSync('${REMOTE_DB}', { readOnly: true });`,
  `db.exec("VACUUM INTO '${REMOTE_TMP}'");`,
  'db.close();',
].join(' ')

execFileSync('ssh', ['-o', 'BatchMode=yes', SSH_HOST, `node -e "${snapshotScript.replace(/"/g, '\\"')}"`], {
  stdio: 'inherit',
})

console.log(`[DB:PULL] Downloading snapshot to ${localDbPath}...`)
try {
  execFileSync('scp', ['-o', 'BatchMode=yes', `${SSH_HOST}:${REMOTE_TMP}`, localDbPath], {
    stdio: 'inherit',
  })
} finally {
  execFileSync('ssh', ['-o', 'BatchMode=yes', SSH_HOST, `rm -f ${REMOTE_TMP}`], {
    stdio: 'ignore',
  })
}

const localDb = new DatabaseSync(localDbPath, { readOnly: true })
const corridors = (localDb.prepare('SELECT COUNT(*) AS count FROM corridors').get() as { count: number }).count
const traffic = (localDb.prepare('SELECT COUNT(*) AS count FROM traffic_logs').get() as { count: number }).count
const weather = (localDb.prepare('SELECT COUNT(*) AS count FROM weather_logs').get() as { count: number }).count
localDb.close()

console.log(
  `[DB:PULL] Done! Local data/traffic.db now has ${corridors} corridors, ${traffic} traffic logs, and ${weather} weather logs.`
)
