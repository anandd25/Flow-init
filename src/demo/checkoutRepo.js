// Built-in sample repository ("Checkout Service") so judges can try the app without any GitHub setup.
// It contains deliberate defects that the generated tests surface.

export const DEMO_REPO = {
  name: 'demo/checkout-service',
  files: [
    {
      path: 'src/routes/checkout.js',
      content: `import express from 'express';
import { validateOrder } from '../services/validation.js';
import { calculateTotals } from '../services/pricing.js';
import { chargeCard } from '../adapters/payments.js';
import { saveOrder } from '../adapters/orders-db.js';

const router = express.Router();

export async function checkoutHandler(req, res) {
  const order = req.body;
  const check = validateOrder(order);
  if (!check.valid) {
    return res.status(400).json({ error: check.error });
  }
  const priced = calculateTotals(order);
  const charge = await chargeCard(order.paymentToken, priced.total, order.currency);
  if (!charge.ok) {
    return res.status(402).json({ error: 'Payment failed' });
  }
  const saved = await saveOrder({ ...order, total: priced.total, chargeId: charge.id });
  return res.status(201).json({ orderId: saved.id, total: priced.total });
}

router.post('/checkout', checkoutHandler);
export default router;
`
    },
    {
      path: 'src/services/validation.js',
      content: `const MAX_ITEMS = 50;

export function validateOrder(order) {
  if (!order) {
    return { valid: false, error: 'Order is required' };
  }
  if (!order.email || !order.email.includes('@')) {
    return { valid: false, error: 'A valid email is required' };
  }
  if (!Array.isArray(order.items) || order.items.length === 0) {
    return { valid: false, error: 'Cart is empty' };
  }
  if (order.items.length > MAX_ITEMS) {
    return { valid: false, error: 'Too many items' };
  }
  for (const item of order.items) {
    if (item.quantity < 0) {
      return { valid: false, error: 'Invalid quantity' };
    }
  }
  return { valid: true };
}
`
    },
    {
      path: 'src/services/pricing.js',
      content: `import { lookupCoupon } from './coupons.js';

const TAX_RATE = 0.2;

export function applyDiscount(subtotal, discountPercent) {
  if (typeof subtotal !== 'number') {
    throw new Error('subtotal must be a number');
  }
  const discount = subtotal * (discountPercent / 100);
  return Math.round((subtotal - discount) * 100) / 100;
}

export function calculateTotals(order) {
  const subtotal = order.items.reduce((sum, item) => sum + item.price * item.quantity, 0);
  const coupon = order.coupon ? lookupCoupon(order.coupon) : null;
  const percent = coupon ? coupon.percent : order.discountPercent || 0;
  const discounted = applyDiscount(subtotal, percent);
  const total = Math.round(discounted * (1 + TAX_RATE) * 100) / 100;
  return { subtotal, total };
}
`
    },
    {
      path: 'src/services/coupons.js',
      content: `const COUPONS = {
  SAVE10: { percent: 10, expires: '2030-01-01' },
  WELCOME: { percent: 20, expires: '2020-01-01' }
};

export function lookupCoupon(code) {
  const coupon = COUPONS[code.toUpperCase()];
  if (!coupon) {
    return null;
  }
  return coupon;
}
`
    },
    {
      path: 'src/adapters/payments.js',
      content: `import Stripe from 'stripe';

const stripe = new Stripe(process.env.STRIPE_KEY);

export async function chargeCard(token, amount, currency = 'USD') {
  if (!token) {
    throw new Error('Payment token required');
  }
  const charge = await stripe.charges.create({ amount: Math.round(amount * 100), currency, source: token });
  return { ok: charge.status === 'succeeded', id: charge.id };
}
`
    },
    {
      path: 'src/adapters/orders-db.js',
      content: `import { db } from './client.js';

export async function saveOrder(order) {
  const result = await db.collection('orders').insertOne(order);
  return { id: result.insertedId };
}
`
    }
  ]
};

export const DEMO_REQUIREMENTS = [
  'Discount cannot exceed 50% of the subtotal.',
  'Negative quantities or prices must be rejected before the customer is charged.',
  'An order needs a valid email and at least one item.',
  'Payment must never be attempted for a non-positive amount.',
  'Expired coupons must be rejected.'
];
