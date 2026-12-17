// ~/.dashcam/projects.json, the list of projects that have recordings and
// every recordings folder each has used. Shared by the player server (which
// lists them) and the browser host (which adds a project when it records).
//
//   { version: 1, projects: [{ path, folders: [<recordings folder>], addedAt }] }
//
// Projects keep the order they were added in, so a root's number, and the
// recording keys that use it, stay the same while the list grows.
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const DASHCAM_HOME = join(homedir(), '.dashcam')
const PROJECTS_FILE = join(DASHCAM_HOME, 'projects.json')

export async function readProjects() {
  try {
    const data = JSON.parse(await readFile(PROJECTS_FILE, 'utf8'))
    return Array.isArray(data?.projects)
      ? data.projects
          .filter(p => typeof p?.path === 'string' && Array.isArray(p.folders))
          .map(p => ({ ...p, folders: p.folders.filter(f => typeof f === 'string') }))
      : []
  } catch {
    return []
  }
}

// Adds a project and one of its recordings folders. Folders that are gone
// are dropped on the way, and then projects left with none; the folder being
// added stays even before it exists (its session may not have recorded yet).
// Writes go one at a time within a process, through a temporary file and a
// rename, so the file is never half written.
let queue = Promise.resolve()
export function addProject(project, folder) {
  const run = async () => {
    const exists = path => stat(path).then(s => s.isDirectory(), () => false)
    const projects = []
    for (const p of await readProjects()) {
      const keep = []
      for (const f of p.folders) if ((p.path === project && f === folder) || (await exists(f))) keep.push(f)
      if (keep.length || p.path === project) projects.push({ ...p, folders: keep })
    }
    let entry = projects.find(p => p.path === project)
    if (!entry) projects.push((entry = { path: project, folders: [], addedAt: Date.now() }))
    if (entry.folders.includes(folder)) return
    entry.folders.push(folder)
    await mkdir(DASHCAM_HOME, { recursive: true })
    const tmp = `${PROJECTS_FILE}.${process.pid}.${Date.now()}.tmp`
    await writeFile(tmp, JSON.stringify({ version: 1, projects }, null, 2) + '\n')
    await rename(tmp, PROJECTS_FILE)
  }
  queue = queue.then(run, run)
  return queue
}
