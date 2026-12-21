// Built-in Python (Flask) version of the checkout service, with the same planted defects as the JS demo.
// Python cannot run inside Forge, so these blocks are executed by LLM simulation (labelled "simulated").

export const DEMO_PY_REPO = {
  name: 'demo/checkout-service-python',
  files: [
    {
      path: 'app/routes.py',
      content: `from flask import Blueprint, request, jsonify
from app.validation import validate_order
from app.pricing import calculate_totals
from app.payments import charge_card
from app.orders_db import save_order

bp = Blueprint("checkout", __name__)


@bp.route("/checkout", methods=["POST"])
def checkout():
    return handle_checkout(request.get_json())


def handle_checkout(order):
    check = validate_order(order)
    if not check["valid"]:
        return jsonify({"error": check["error"]}), 400
    priced = calculate_totals(order)
    charge = charge_card(order["payment_token"], priced["total"], order.get("currency", "USD"))
    if not charge["ok"]:
        return jsonify({"error": "Payment failed"}), 402
    saved = save_order({**order, "total": priced["total"], "charge_id": charge["id"]})
    return jsonify({"order_id": saved["id"], "total": priced["total"]}), 201
`
    },
    {
      path: 'app/validation.py',
      content: `MAX_ITEMS = 50


def validate_order(order):
    if not order:
        return {"valid": False, "error": "Order is required"}
    if not order.get("email") or "@" not in order["email"]:
        return {"valid": False, "error": "A valid email is required"}
    if len(order["items"]) == 0:
        return {"valid": False, "error": "Cart is empty"}
    if len(order["items"]) > MAX_ITEMS:
        return {"valid": False, "error": "Too many items"}
    for item in order["items"]:
        if item["quantity"] < 0:
            return {"valid": False, "error": "Invalid quantity"}
    return {"valid": True}
`
    },
    {
      path: 'app/pricing.py',
      content: `from app.coupons import lookup_coupon

TAX_RATE = 0.2


def apply_discount(subtotal, discount_percent):
    if not isinstance(subtotal, (int, float)):
        raise TypeError("subtotal must be a number")
    discount = subtotal * (discount_percent / 100)
    return round(subtotal - discount, 2)


def calculate_totals(order):
    subtotal = sum(item["price"] * item["quantity"] for item in order["items"])
    coupon = lookup_coupon(order["coupon"]) if order.get("coupon") else None
    percent = coupon["percent"] if coupon else order.get("discount_percent", 0)
    discounted = apply_discount(subtotal, percent)
    total = round(discounted * (1 + TAX_RATE), 2)
    return {"subtotal": subtotal, "total": total}
`
    },
    {
      path: 'app/coupons.py',
      content: `COUPONS = {
    "SAVE10": {"percent": 10, "expires": "2030-01-01"},
    "WELCOME": {"percent": 20, "expires": "2020-01-01"},
}


def lookup_coupon(code):
    coupon = COUPONS.get(code.upper())
    if not coupon:
        return None
    return coupon
`
    },
    {
      path: 'app/payments.py',
      content: `import stripe


def charge_card(token, amount, currency="USD"):
    if not token:
        raise ValueError("Payment token required")
    charge = stripe.Charge.create(amount=int(amount * 100), currency=currency, source=token)
    return {"ok": charge.status == "succeeded", "id": charge.id}
`
    },
    {
      path: 'app/orders_db.py',
      content: `from app.db import db


def save_order(order):
    result = db.orders.insert_one(order)
    return {"id": str(result.inserted_id)}
`
    }
  ]
};
