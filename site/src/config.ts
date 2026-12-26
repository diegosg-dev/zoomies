/**
 * Everything about selling Zoomies is decided here and nowhere else.
 *
 * The site sells only when BOTH `price` and `checkoutUrl` are filled in. Until
 * then every buy button turns into "not on sale yet", so nobody can pay by
 * accident.
 */
export interface Shop {
  /** as shown to people, with currency, e.g. '$39'. null = not decided */
  price: string | null
  /** payment page of the shop (Stripe, Paddle, Lemon Squeezy ...). null = not on sale */
  checkoutUrl: string | null
  /** what the price means, shown next to it */
  terms: string
  /** ask for e-mail addresses while it is not on sale. The server needs WAITLIST=on as well */
  waitlist: boolean
  /** shown in the footer when set */
  supportEmail: string | null
}

export const shop: Shop = {
  price: null,
  checkoutUrl: null,
  terms: 'Annual license for Windows. No account or cloud.',
  waitlist: false,
  supportEmail: null
}

export type Sale = { open: true; price: string; url: string } | { open: false }

/** On sale only with a price and a real https payment page. */
export function saleOf(s: Shop): Sale {
  if (!s.price?.trim() || !s.checkoutUrl) return { open: false }
  try {
    const url = new URL(s.checkoutUrl)
    return url.protocol === 'https:' ? { open: true, price: s.price.trim(), url: url.href } : { open: false }
  } catch {
    return { open: false }
  }
}
