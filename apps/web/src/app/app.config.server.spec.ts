import { ErrorHandler } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { serverConfig } from './app.config.server'

describe('the configuration of the renderer', () => {
  afterEach(() => vi.restoreAllMocks())

  // The browser's handler prints the whole error; the renderer's console is the container's log.
  it('writes no text of an error to the log', () => {
    const write = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    TestBed.configureTestingModule({ providers: serverConfig.providers })
    TestBed.inject(ErrorHandler).handleError(new TypeError('search 0912345678 failed'))
    expect(write).toHaveBeenCalledExactlyOnceWith('ERROR', expect.stringContaining('"name":"TypeError"'))
    expect(write.mock.calls.flat().join(' ')).not.toContain('0912345678')
  })
})
