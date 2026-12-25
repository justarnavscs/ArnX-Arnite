import test from 'node:test'
import assert from 'node:assert/strict'
import { avatarUiMode } from '../../src/auth/avatar-access.js'
const now=Date.parse('2026-12-25T00:00:00Z'), until='2026-12-25T00:10:00Z'
test('owner pilot discovery is separate from public UI, fail closed for partial and expired flags',()=>{
  assert.equal(avatarUiMode({},'owner',now),null)
  assert.equal(avatarUiMode({general:'true'},'commenter',now),'public')
  const pilot={general:'false',pilot:'true',until}
  assert.equal(avatarUiMode(pilot,'owner',now),'pilot')
  for(const role of ['co_owner','coowner','md','admin','commenter','viewer',null]) assert.equal(avatarUiMode(pilot,role,now),null)
  for(const config of [{...pilot,until:undefined},{...pilot,general:'true'},{...pilot,pilot:'false'},{...pilot,until:'2026-12-25T01:00:00Z'}]) assert.equal(avatarUiMode(config,'owner',now),null)
  assert.equal(avatarUiMode(pilot,'owner',Date.parse(until)),null)
})
