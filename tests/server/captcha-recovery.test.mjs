import test from 'node:test'
import assert from 'node:assert/strict'
import { captchaRecovery,MAX_AUTOMATIC_RETRIES,AUTOMATIC_RETRY_DELAY_MS } from '../../src/auth/captcha-recovery.js'
test('only documented transient network and timeout codes are retried once; no arbitrary provider code escapes',()=>{
  assert.equal(MAX_AUTOMATIC_RETRIES,1);assert.equal(AUTOMATIC_RETRY_DELAY_MS,750)
  for(const code of ['110600',110620,'200500']) assert.equal(captchaRecovery(code).retry,true)
  for(const code of ['110100','110110','110200','400020','400021','400070',200100,'300123','600123',undefined,null,{},'private-provider-sentinel',401]) {
    const result=captchaRecovery(code)
    assert.equal(result.retry,false)
    assert.ok(!JSON.stringify(result).includes('private-provider-sentinel'))
  }
  assert.equal(captchaRecovery('110200').status,'configuration')
  assert.equal(captchaRecovery('200100').status,'clock')
  assert.equal(captchaRecovery('600123').status,'challenge')
})
