// Checks the multi-language path: extraction, call graph, test generation, LLM simulation and the
// Groq -> Gemini fallback (with a fake transport, no network or keys needed).
process.env.CONTEXTFLOW_DEV = '1';
process.env.GROQ_API_KEY = 'fake-groq';
process.env.GEMINI_API_KEY = 'fake-gemini';

const { buildGraph } = await import('../src/lib/graph.js');
const { heuristicTests } = await import('../src/lib/testgen.js');
const { DEMO_PY_REPO } = await import('../src/demo/checkoutRepoPy.js');
const llm = await import('../src/lib/llm.js');
const service = await import('../src/lib/service.js');

let failures = 0;
const ok = (cond, msg) => {
  console.log((cond ? 'OK   ' : 'FAIL ') + msg);
  if (!cond) failures++;
};
const short = (id) => id.split('::').pop();

// ---- Python demo graph
const g = buildGraph(DEMO_PY_REPO.files);
console.log('python stats', JSON.stringify(g.stats));
const names = g.blocks.map((b) => b.name);
ok(['checkout', 'handle_checkout', 'validate_order', 'calculate_totals', 'apply_discount', 'lookup_coupon', 'charge_card', 'save_order'].every((n) => names.includes(n)), 'python blocks: ' + names.join(', '));
const edges = g.edges.map((e) => `${short(e.from)}>${short(e.to)}`);
ok(['checkout>handle_checkout', 'handle_checkout>validate_order', 'handle_checkout>calculate_totals', 'handle_checkout>charge_card', 'handle_checkout>save_order', 'calculate_totals>apply_discount', 'calculate_totals>lookup_coupon'].every((e) => edges.includes(e)), 'python edges: ' + edges.join(', '));
const route = g.blocks.find((b) => b.name === 'checkout');
ok(route.route && route.route.method === 'POST' && route.route.path === '/checkout', 'flask route detected: ' + JSON.stringify(route.route));
ok(g.blocks.every((b) => b.lang === 'python' && b.execution === 'simulated'), 'python blocks are marked simulated');
const val = g.blocks.find((b) => b.name === 'validate_order');
console.log('validate_order guards', JSON.stringify(val.analysis.guards));
ok(val.analysis.guards.some((x) => x.op === '>' && x.value === 50), 'len(order["items"]) > MAX_ITEMS guard resolved to 50');
ok(val.analysis.guards.some((x) => x.op === '<' && x.value === 0 && x.path.join('.') === 'items.[].quantity'), 'loop alias guard item["quantity"] < 0 -> order.items[].quantity');
ok(!val.analysis.accessed.some((a) => a.path.includes('ge')), 'order.get("email") not misread as field "ge"');
const tv = heuristicTests(val);
ok(tv.some((t) => /length = 51/.test(t.title)), 'boundary test from python guard: ' + tv.map((t) => t.title).join(' | '));
const charge = g.blocks.find((b) => b.name === 'charge_card');
ok(charge.sideEffects.some((s) => /stripe/.test(s)), 'stripe call recorded as external: ' + charge.sideEffects.join(','));

// ---- other languages
const samples = [
  {
    path: 'internal/orders/service.go',
    content: `package orders

import "errors"

type Service struct{ repo Repo }

func (s *Service) Place(o Order) (string, error) {
	if len(o.Items) == 0 {
		return "", errors.New("empty")
	}
	total := Total(o)
	return s.repo.Save(o, total)
}

func Total(o Order) int {
	t := 0
	for _, i := range o.Items {
		t += i.Price * i.Qty
	}
	return t
}

func Register(r *gin.Engine, s *Service) {
	r.POST("/orders", s.PlaceHandler)
}
`
  },
  {
    path: 'src/main/java/shop/OrderController.java',
    content: `package shop;

@RestController
public class OrderController {
    private final PricingService pricing;

    @PostMapping("/orders")
    public ResponseEntity<Order> create(@RequestBody OrderRequest req) {
        if (req.quantity < 1) {
            throw new IllegalArgumentException("quantity");
        }
        int total = computeTotal(req.price, req.quantity);
        return ResponseEntity.ok(new Order(total));
    }

    private int computeTotal(int price, int quantity) {
        return price * quantity;
    }
}
`
  },
  {
    path: 'app/services/refund.rb',
    content: `class Refund
  def call(amount, reason)
    raise ArgumentError, "negative" if amount < 0
    notify(reason)
    amount
  end

  def notify(reason)
    Mailer.deliver(reason)
  end
end
`
  }
];
const g2 = buildGraph(samples);
const n2 = g2.blocks.map((b) => `${b.name}[${b.lang}${b.route ? ' ' + b.route.method + ' ' + b.route.path : ''}](${b.params.join(',')})`);
console.log('multi-language blocks:', n2.join('  '));
const e2 = g2.edges.map((e) => `${short(e.from)}>${short(e.to)}`);
console.log('multi-language edges:', e2.join(', '));
ok(e2.includes('Service.Place>Total'), 'go method -> function edge');
ok(e2.includes('OrderController.create>OrderController.computeTotal'), 'java method -> private method edge');
ok(e2.includes('Refund.call>Refund.notify'), 'ruby method -> method edge');
ok(g2.blocks.find((b) => b.name === 'OrderController.create')?.route?.path === '/orders', 'spring @PostMapping route');
ok(g2.stats.languages.go === 3 && g2.stats.languages.java === 2 && g2.stats.languages.ruby === 2, 'languages ' + JSON.stringify(g2.stats.languages));

// ---- LLM fallback: Groq 429 -> Gemini answers
const seen = [];
llm.__setTransport(async (provider, body) => {
  seen.push(provider.name);
  if (provider.name === 'Groq') return { ok: false, status: 429, json: async () => ({}) };
  const user = JSON.parse(body.messages[1].content);
  if (user.inputs) {
    // simulation request: pretend negative quantity is accepted (the planted bug)
    const results = user.inputs.map((i) => ({ id: i.id, outcome: 'returned', value: { subtotal: -5, total: -6 }, error: null, res: null, calls: [{ target: 'apply_discount', args: [-5, 0], returned: -5, stub: 'repo' }] }));
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: JSON.stringify({ results }) } }] }) };
  }
  const tests = [{ title: 'negative quantity is rejected', category: 'business_rule', args: [{ items: [{ price: 5, quantity: -1 }] }], expect: { type: 'rejects' }, rationale: 'rule', requirement: 'Negative quantities must be rejected', mode: 'isolated' }];
  return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '```json\n' + JSON.stringify({ tests }) + '\n```' } }] }) };
});

ok(llm.llmLabel().startsWith('Groq') && llm.llmLabel().includes('fallback Gemini'), 'label: ' + llm.llmLabel());

const s = await service.ingest('poly', { demo: 'python' }, null);
ok(s.graph.blocks.length >= 8, 'service ingest python demo');
const calc = s.graph.blocks.find((b) => b.name === 'calculate_totals');
const gen = await service.generate('poly', calc.id);
ok(gen.engine === 'Gemini' && gen.tests[0].source === 'llm', `generate fell back to ${gen.engine}; first test "${gen.tests[0].title}"`);
ok(seen.join(',') === 'Groq,Groq,Gemini', 'provider order (Groq retried once after 429, then Gemini): ' + seen.join(','));
ok(JSON.stringify(llm.compact({ items: Array(51).fill({ q: 1 }), few: [1, 2] })) === '{"items":{"__array_of":51,"each":{"q":1}},"few":[1,2]}', 'long identical arrays are compacted for the LLM');

const run = await service.runCases('poly', calc.id, { caseIds: [gen.tests[0].id] });
const r = run.runs[gen.tests[0].id];
ok(r.simulated === true && r.status === 'failed', `simulated run: ${r.status} - ${r.message}`);

const inj = await service.inject('poly', calc.id, { args: [{ items: [{ price: 5, quantity: -1 }] }], mode: 'isolated', expectType: 'rejects' });
ok(inj.injection.run.simulated && inj.touched.some((t) => t.endsWith('::apply_discount')), 'inject simulated, touched: ' + inj.touched.map(short).join(' > '));

// all providers failing -> clear error, no crash
llm.__setTransport(async () => ({ ok: false, status: 500, json: async () => ({}) }));
const inj2 = await service.inject('poly', calc.id, { args: [{}], mode: 'isolated' });
ok(inj2.injection.evaluation.status === 'error' && /All LLM providers failed/.test(inj2.injection.run.error.message), 'both providers down: ' + inj2.injection.run.error.message);

// no keys -> simulated blocks explain what to set
delete process.env.GROQ_API_KEY;
delete process.env.GEMINI_API_KEY;
const inj3 = await service.inject('poly', calc.id, { args: [{}], mode: 'isolated' });
ok(/GROQ_API_KEY/.test(inj3.injection.run.error.message), 'no key message: ' + inj3.injection.run.error.message);

console.log(failures ? `\n${failures} FAILED` : '\nALL OK');
process.exitCode = failures ? 1 : 0;
