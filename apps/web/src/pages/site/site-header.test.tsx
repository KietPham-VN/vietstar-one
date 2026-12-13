import { act, fireEvent, screen, within } from '@testing-library/react'
import { PublicCatalogService } from '@vietstar/api-client/catalog/public'
import { describe, expect, it } from 'vite-plus/test'
import { createTestApp, renderApp } from '../../test/render-app'

function renderSite(path = '/contact') {
  renderApp(createTestApp(path, (router) => router.service(PublicCatalogService, { getSiteContact: () => ({}) })))
}

const panel = () => document.getElementById(screen.getByRole('button', { name: 'Menu điều hướng' }).getAttribute('aria-controls') ?? '')

describe('SiteHeader', () => {
  it('keeps every link on one line and outside any scrolling box', async () => {
    renderSite()
    const nav = await screen.findByRole('navigation', { name: 'Điều hướng website', hidden: true })
    expect(nav.closest('[class*="overflow-"]')).toBeNull()
    for (const link of within(nav).getAllByRole('link', { hidden: true })) expect(link).toHaveClass('whitespace-nowrap')
  })

  it('opens the navigation from the menu button below 768 px and closes it with Escape', async () => {
    renderSite()
    const button = await screen.findByRole('button', { name: 'Menu điều hướng' })
    expect(button).toHaveAttribute('aria-expanded', 'false')
    expect(panel()).toHaveClass('hidden', 'md:block')
    expect(within(panel()!).queryByLabelText('Giao diện')).toBeNull()

    fireEvent.click(button)
    expect(button).toHaveAttribute('aria-expanded', 'true')
    expect(panel()).not.toHaveClass('hidden')
    expect(within(panel()!).getByLabelText('Giao diện')).toBeInTheDocument()

    fireEvent.keyDown(button, { key: 'Escape' })
    expect(button).toHaveAttribute('aria-expanded', 'false')
    expect(button).toHaveFocus()
  })

  it('closes the menu when a link is chosen', async () => {
    renderSite()
    const button = await screen.findByRole('button', { name: 'Menu điều hướng' })
    fireEvent.click(button)
    await act(async () => fireEvent.click(within(panel()!).getByRole('link', { name: 'Sản phẩm' })))
    expect(button).toHaveAttribute('aria-expanded', 'false')
    expect(await screen.findByRole('heading', { level: 1, name: 'Danh mục sản phẩm' })).toBeInTheDocument()
  })
})
