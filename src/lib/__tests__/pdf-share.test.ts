import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type jsPDF from 'jspdf'
import { deliverPdf } from '../pdf-share'

const fakeDoc = { output: vi.fn(() => new Blob(['%PDF'], { type: 'application/pdf' })) } as unknown as jsPDF

function setTouch(isTouch: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: vi.fn((q: string) => ({ matches: isTouch && q === '(pointer: coarse)', media: q })),
  })
}

describe('deliverPdf', () => {
  let clickSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test')
  })

  afterEach(() => {
    vi.restoreAllMocks()
    // @ts-expect-error cleanup test-only props
    delete navigator.share
    // @ts-expect-error cleanup test-only props
    delete navigator.canShare
  })

  it('downloads on desktop (no window.open)', async () => {
    setTouch(false)
    const openSpy = vi.spyOn(window, 'open')
    const result = await deliverPdf(fakeDoc, 'a.pdf', 'A')
    expect(result).toBe('downloaded')
    expect(clickSpy).toHaveBeenCalledTimes(1)
    expect(openSpy).not.toHaveBeenCalled()
  })

  it('uses the share sheet on phones when files can be shared', async () => {
    setTouch(true)
    const share = vi.fn(() => Promise.resolve())
    Object.assign(navigator, { canShare: () => true, share })
    const result = await deliverPdf(fakeDoc, 'a.pdf', 'A')
    expect(result).toBe('shared')
    expect(share).toHaveBeenCalledTimes(1)
    expect(clickSpy).not.toHaveBeenCalled()
  })

  it('does nothing when the user closes the share sheet', async () => {
    setTouch(true)
    Object.assign(navigator, {
      canShare: () => true,
      share: () => Promise.reject(new DOMException('cancel', 'AbortError')),
    })
    expect(await deliverPdf(fakeDoc, 'a.pdf', 'A')).toBe('cancelled')
    expect(clickSpy).not.toHaveBeenCalled()
  })

  it('falls back to download when sharing fails or mode is "download"', async () => {
    setTouch(true)
    Object.assign(navigator, {
      canShare: () => true,
      share: () => Promise.reject(new DOMException('no', 'NotAllowedError')),
    })
    expect(await deliverPdf(fakeDoc, 'a.pdf', 'A')).toBe('downloaded')
    expect(await deliverPdf(fakeDoc, 'a.pdf', 'A', 'download')).toBe('downloaded')
    expect(clickSpy).toHaveBeenCalledTimes(2)
  })
})
