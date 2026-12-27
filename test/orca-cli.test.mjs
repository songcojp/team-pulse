import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { readOrca } from '../worker/index.mjs'

test('Linux resolves the Orca IDE CLI when the screen reader is on PATH', {
  skip: process.platform !== 'linux'
}, async t => {
  const bin = await mkdtemp(join(tmpdir(), 'pulse-cli-'))
  t.after(() => rm(bin, { recursive: true, force: true }))
  await writeFile(join(bin, 'orca'), '#!/bin/sh\nexit 1\n', { mode: 0o700 })
  await writeFile(join(bin, 'orca-ide'), '#!/bin/sh\nprintf \'%s\\n\' \'{"ok":true,"result":{"bots":[]}}\'\n', { mode: 0o700 })
  const originalPath = process.env.PATH
  const override = process.env.ORCA_CLI_COMMAND
  t.after(() => {
    process.env.PATH = originalPath
    if (override !== undefined) process.env.ORCA_CLI_COMMAND = override
  })
  process.env.PATH = bin
  delete process.env.ORCA_CLI_COMMAND
  assert.deepEqual(await readOrca('bot', 'list'), { bots: [] })
})
