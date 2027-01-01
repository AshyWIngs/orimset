// Opt in with node --test checks/portal/cleanup.test.mjs after make setup.
// Each case owns a full, serial content run and interrupts it at publication 7.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { readdirSync } from 'node:fs'
import process from 'node:process'
import { createInterface } from 'node:readline'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { bounded } from './recovery.test.mjs'

function processes() {
  const result = spawnSync(
    '/bin/ps',
    ['-ax', '-o', 'pid=,ppid=,pgid=,stat=,lstart='],
    {
      encoding: 'utf8',
      timeout: 3000,
    },
  )
  assert.equal(result.status, 0)
  return result.stdout
    .trim()
    .split('\n')
    .map((line) => {
      const [pid, parent, group, state, ...started] = line.trim().split(/\s+/)
      return {
        pid: Number(pid),
        parent: Number(parent),
        group: Number(group),
        state,
        started: started.join(' '),
      }
    })
}

// Never signal a process on the strength of a log message alone. Verify its
// parent and private group against the make process we started.
function checkOwners(run) {
  const { make, bash, browser, supervisor, nuxt } = run
  const snapshot = processes()
  const find = (pid) => snapshot.find((row) => row.pid === pid)
  assert.equal(find(bash)?.group, make)
  for (const pid of [browser, supervisor]) {
    assert.equal(find(pid)?.parent, bash)
    assert.equal(find(pid)?.group, pid)
  }
  assert.equal(find(nuxt)?.parent, supervisor)
  assert.equal(find(nuxt)?.group, supervisor)
  assert.ok(find(run.postgres))
  run.browserStart = find(browser).started
}

function ownedBrowser(run) {
  return processes().find(
    ({ pid, group, started }) =>
      pid === run.browser && group === pid && started === run.browserStart,
  )
}

function awaitStop(run, deadline) {
  const browser = ownedBrowser(run)
  assert.equal(browser?.parent, run.bash)
  if (browser.state.startsWith('T')) return
  assert.ok(Date.now() < deadline, 'Chromium did not stop')
  return delay(10).then(() => awaitStop(run, deadline))
}

function checkCleanup(run) {
  const groups = [run.make, run.supervisor, run.browser]
  const pids = [...groups, run.bash, run.nuxt, run.postgres]
  const remaining = processes().filter(
    ({ pid, group }) => groups.includes(group) || pids.includes(pid),
  )
  assert.deepEqual(remaining, [])
  // The profile, cluster and signal directory are all below this run root.
  assert.ok(!readdirSync('/tmp').includes(run.scratch))
}

function start(t) {
  const child = spawn('make', ['content', 'PORTAL_TEST=1'], {
    detached: true,
    stdio: ['ignore', 'pipe', 'inherit'],
    // The nested node --test commands are independent test runs.
    env: { ...process.env, NODE_TEST_CONTEXT: undefined },
  })
  const exit = once(child, 'close')
  const run = { make: child.pid, exit }
  t.after(async () => {
    // A failed assertion must not strand a suspended browser.
    if (run.browserStart && ownedBrowser(run)?.state.startsWith('T')) {
      process.kill(-run.browser, 'SIGKILL')
    }
    if (child.exitCode !== null || child.signalCode !== null) return
    process.kill(-child.pid, 'SIGTERM')
    await bounded(exit, 30000, 'Interrupted content run failed to exit')
  })
  const ready = Promise.withResolvers()
  const closing = Promise.withResolvers()
  run.closing = closing.promise
  const lines = createInterface({ input: child.stdout })
  lines.on('line', (line) => {
    if (line.includes('Portal recovery supervisor=')) {
      run.supervisor = Number(line.match(/supervisor=(\d+)/)?.[1])
      run.browser = Number(line.match(/browser=(\d+)/)?.[1])
      run.postgres = Number(line.match(/postgres=(\d+)/)?.[1])
      run.bash = Number(line.match(/bash=(\d+)/)?.[1])
      run.scratch = line.match(/scratch=\/tmp\/(orimset-pg\.\w{8}) /)?.[1]
    }
    if (line.includes('Portal recovery run=')) {
      run.nuxt = Number(line.match(/pid=(\d+)/)?.[1])
    }
    if (line.includes('Portal cleanup status=')) {
      run.status = Number(line.match(/status=(\d+)/)?.[1])
    }
    if (line.includes('Portal recovery initial SSR')) ready.resolve(run)
    if (line.includes('Portal recovery closing Chromium')) closing.resolve()
  })
  const premature = exit.then(([code]) =>
    assert.fail('Content run exited before publication 7: ' + code),
  )
  return bounded(
    Promise.race([ready.promise, premature]),
    360000,
    'Startup timeout',
  )
}

async function interrupt(run, scenario) {
  if (scenario === 'Nuxt exit') {
    process.kill(run.nuxt, 'SIGKILL')
    return
  }
  process.kill(run.browser, 'SIGSTOP')
  await awaitStop(run, Date.now() + 1000)
  if (scenario === 'supervisor crash') {
    process.kill(run.supervisor, 'SIGKILL')
    return
  }
  process.kill(run.bash, 'SIGTERM')
  if (scenario === 'slow Chromium') {
    await bounded(run.closing, 5000, 'Browser.close not requested')
    await delay(2000)
    assert.match(ownedBrowser(run)?.state, /^T/)
    assert.ok(process.kill(run.supervisor, 0))
    process.kill(run.browser, 'SIGCONT')
  }
}

for (const [scenario, expectedStatus] of [
  ['slow Chromium', 130],
  ['frozen Chromium', 130],
  ['supervisor crash', 137],
  ['Nuxt exit', 1],
]) {
  test('Portal cleanup after ' + scenario, { timeout: 430000 }, async (t) => {
    const run = await start(t)
    assert.ok(run.scratch)
    assert.ok(readdirSync('/tmp').includes(run.scratch))
    checkOwners(run)
    const startTime = Date.now()
    await interrupt(run, scenario)
    const [code, signal] = await bounded(run.exit, 30000, 'Cleanup timeout')
    assert.equal(signal, null)
    assert.notEqual(code, 0)
    assert.equal(run.status, expectedStatus)
    checkCleanup(run)
    t.diagnostic(
      `Bash exit ${run.status}, cleanup ${Date.now() - startTime} ms, no processes or scratch`,
    )
  })
}
