"""Writes contracts/test-vectors/assistant-*.json (contracts/assistant/README.md, "The vectors").

The cases' inputs are written here by hand; the expected values are computed by this script's reading of the README.
Java is the reference: sdks/java/egradx-assistant's EgradxAssistantContractTest and EgradxGuardContractTest check
every case of every file with Java's own code, and when they disagree with this script, Java decides and this script
is fixed. After changing a case:

    .venv/Scripts/python.exe contracts/assistant/generate-vectors.py
    mvn -f sdks/java/egradx-assistant/pom.xml clean test

No SDK's tests read this script; Node and Python check the JSON files with their own code.
"""
import base64, hashlib, hmac, json, math, pathlib, re, copy

ROOT = pathlib.Path(__file__).resolve().parents[1] / "test-vectors"

def jcs(v): return json.dumps(v, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
def sha(s): return hashlib.sha256(s.encode("utf-8")).hexdigest()
def write(name, obj):
    (ROOT / name).write_text(json.dumps(obj, indent=2, ensure_ascii=False) + "\n", encoding="utf-8", newline="\n")
    print("wrote", name)

# ---------------------------------------------------------------- guards
LIT_AUTH = r"[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}"
LIT_NAME = r"[A-Za-z0-9_.-]{1,64}"
IDENT = r"[A-Za-z_][A-Za-z0-9_]{0,63}"
C_AUTHN = re.compile(r"isAuthenticated\(\s*\)")
C_ONE = re.compile(rf"hasAuthority\(\s*'({LIT_AUTH})'\s*\)")
C_ANY = re.compile(rf"hasAnyAuthority\(\s*('{LIT_AUTH}'(?:\s*,\s*'{LIT_AUTH}')*)\s*\)")
C_CAN = re.compile(rf"@egradxAccess\.can\(\s*'({LIT_NAME})'\s*,\s*#({IDENT})\s*,\s*'({LIT_NAME})'\s*\)")
SEP = re.compile(r"\s+and\s+|\s*&&\s*")

def parse_guard(expr):
    if expr is None: return {"refused": "NO_GUARD"}
    e = expr.strip()
    if not e: return {"refused": "UNSUPPORTED"}
    alls, anys, access, any_seen = set(), None, [], False
    for clause in SEP.split(e):
        if (m := C_AUTHN.fullmatch(clause)): continue
        if (m := C_ONE.fullmatch(clause)): alls.add(m.group(1)); continue
        if (m := C_ANY.fullmatch(clause)):
            if any_seen: return {"refused": "UNSUPPORTED"}
            any_seen = True; anys = set(re.findall(rf"'({LIT_AUTH})'", m.group(1))); continue
        if (m := C_CAN.fullmatch(clause)):
            access.append({"type": m.group(1), "idParam": m.group(2), "action": m.group(3), "authority": f"{m.group(1)}.{m.group(3)}"}); continue
        return {"refused": "UNSUPPORTED"}
    return {"x-egradx-authorities": {"all": sorted(alls), "any": sorted(anys or [])}, "x-egradx-access": access}

guard_cases = [
    ("signed in", "isAuthenticated()"),
    ("one authority", "hasAuthority('order.read')"),
    ("any of, sorted", "hasAnyAuthority('order.read', 'order.manage')"),
    ("record rule", "@egradxAccess.can('order', #id, 'cancel')"),
    ("authority and record rule", "hasAuthority('inventory.update') and @egradxAccess.can('warehouse', #warehouseId, 'adjust')"),
    ("and, &&, duplicates, sorted", "hasAuthority('b.write') && hasAuthority('a.read') and hasAuthority('b.write')"),
    ("spaces inside and around", "  hasAuthority( 'customer.read' )  "),
    ("signed in and an authority", "isAuthenticated() and hasAuthority('customer.write')"),
    ("two record rules keep their order", "hasAuthority('egradx.user.manage') and @egradxAccess.can('note', #id, 'edit') and @egradxAccess.can('order', #orderId, 'read')"),
    ("all and any together", "hasAuthority('report.read') and hasAnyAuthority('region.north', 'region.east')"),
    ("&& without spaces", "hasAuthority('a.read')&&hasAuthority('b.read')"),
    ("or", "hasAuthority('a.read') or hasAuthority('b.read')"),
    ("not", "!hasAuthority('a.read')"),
    ("not as a word", "not hasAuthority('a.read')"),
    ("hasRole", "hasRole('ADMIN')"),
    ("permitAll", "permitAll()"),
    ("denyAll", "denyAll()"),
    ("non-literal authority", "hasAuthority(authorityName)"),
    ("double-quoted literal", "hasAuthority(\"customer.read\")"),
    ("another bean", "@egradxAccessGuard.isMemberOf(#id) and hasAuthority('egradx.user.manage')"),
    ("parentheses", "(hasAuthority('a.read'))"),
    ("two any-of clauses", "hasAnyAuthority('a.read', 'b.read') and hasAnyAuthority('c.read')"),
    ("record id from a property", "@egradxAccess.can('order', #order.id, 'cancel')"),
    ("empty any-of", "hasAnyAuthority()"),
    ("dangling and", "hasAuthority('a.read') and"),
    ("and glued to a parenthesis", "hasAuthority('a.read')and hasAuthority('b.read')"),
    ("wrong case", "HasAuthority('a.read')"),
    ("blank", "   "),
    ("authority with a space", "hasAuthority('a read')"),
]
guards = []
for name, expr in guard_cases:
    guards.append({"name": name, "expression": expr, **parse_guard(expr)})
def effective(cls, meth):
    return parse_guard(meth if meth is not None else cls)
prec_cases = [
    ("class only", "hasAuthority('order.read')", None),
    ("method replaces class", "hasAuthority('order.read')", "hasAuthority('order.create')"),
    ("neither", None, None),
    ("a refused class guard replaced by a readable method guard", "hasRole('ADMIN')", "hasAuthority('order.create')"),
    ("a readable class guard replaced by a refused method guard", "hasAuthority('order.read')", "hasAuthority('a.read') or hasAuthority('b.read')"),
    ("method only", None, "@egradxAccess.can('order', #id, 'cancel')"),
]
precedence = [{"name": n, "classGuard": c, "methodGuard": m, **effective(c, m)} for n, c, m in prec_cases]
write("assistant-guards.json", {
    "description": "Reading an operation's guard into x-egradx-authorities and x-egradx-access (contracts/assistant/README.md, section 2; contracts/assistant/openapi-extensions.schema.json). 'expressions': a @PreAuthorize expression and either the two extension values or 'refused' (UNSUPPORTED: not one of the accepted forms; the operation can't be a tool). The accepted forms, joined by ' and ' (whitespace around it) or '&&' (whitespace optional): isAuthenticated(), hasAuthority('<a>'), hasAnyAuthority('<a>', ...) at most once, @egradxAccess.can('<type>', #<param>, '<action>'); whitespace is allowed around the whole expression, inside the parentheses and around commas; literals are single-quoted, authorities match [A-Za-z0-9][A-Za-z0-9_.:-]{0,127}, types and actions [A-Za-z0-9_.-]{1,64}, params [A-Za-z_][A-Za-z0-9_]{0,63}. all and any are sorted (byte order) without duplicates; access keeps written order. 'precedence': which guard applies, the method's replacing the class's; no guard at all is refused as NO_GUARD (null means no annotation). Node and Python check the same extension values from their own guards (requireAuthority/requireAccess/requireSignedIn, require_authority/requires_access); the expression strings are Java's.",
    "expressions": guards,
    "precedence": precedence,
})

# ---------------------------------------------------------------- tool schema
KEEP = {"type", "properties", "required", "items", "enum", "const", "description", "format", "additionalProperties"}
FORMATS = {"date-time", "date", "time", "duration", "email", "hostname", "uri", "uuid", "ipv4", "ipv6"}

class Refuse(Exception): pass

def snake(op):
    s = re.sub(r"([A-Z]+)([A-Z][a-z])", r"\1_\2", op)
    s = re.sub(r"([a-z0-9])([A-Z])", r"\1_\2", s)
    return s.lower()

def tool_name(raw):
    n = re.sub(r"[^a-zA-Z0-9_-]", "_", raw)
    n = re.sub(r"_+", "_", n).strip("_")
    if len(n) > 64: n = n[:55] + "_" + sha(n)[:8]
    return n

def model_schema(s, comps, stack):
    if "$ref" in s:
        ref = s["$ref"].split("/")[-1]
        if ref in stack: raise Refuse("RECURSIVE_SCHEMA")
        return model_schema(comps[ref], comps, stack | {ref})
    if "oneOf" in s or "allOf" in s: raise Refuse("UNSUPPORTED_SCHEMA")
    if "anyOf" in s:
        alts = s["anyOf"]; nonnull = [a for a in alts if a != {"type": "null"}]
        if len(alts) != 2 or len(nonnull) != 1: raise Refuse("UNSUPPORTED_SCHEMA")
        inner = model_schema(nonnull[0], comps, stack)
        t = inner.get("type")
        if isinstance(t, str): inner["type"] = [t, "null"]
        elif isinstance(t, list) and "null" not in t: inner["type"] = t + ["null"]
        if "description" in s and "description" not in inner: inner["description"] = s["description"]
        return inner
    out = {}
    for k, v in s.items():
        if k not in KEEP: continue
        if k == "format" and v not in FORMATS: continue
        if k in ("properties", "required", "items", "additionalProperties"): continue
        out[k] = v
    types = s.get("type"); types = types if isinstance(types, list) else [types]
    if "object" in types:
        props = s.get("properties")
        if not props: raise Refuse("UNSUPPORTED_SCHEMA")
        out["properties"] = {}
        for pn, pv in props.items():
            resolved = pv
            if "$ref" in pv: resolved = comps[pv["$ref"].split("/")[-1]]
            if resolved.get("readOnly") or pv.get("readOnly"): continue
            out["properties"][pn] = model_schema(pv, comps, stack)
        out["required"] = [r for r in s.get("required", []) if r in out["properties"]]
        out["additionalProperties"] = False
    if "array" in types and "items" in s:
        out["items"] = model_schema(s["items"], comps, stack)
    return out

def build_tool(path, method, op, comps, expose):
    marker = op.get("x-egradx-assistant")
    if marker is None and not (expose == "all-reads" and method == "GET"): return None
    if marker is not None and marker["mode"] == "never": return None
    if path.startswith("/egradx/"):
        if marker is None: return None
        raise Refuse("SDK_PATH")
    if "x-egradx-authorities" not in op: raise Refuse("GUARD_UNREADABLE")
    mode = marker["mode"] if marker else "read"
    if marker and "mode" in marker and marker["mode"] == "read" and method != "GET" and not marker.get("safe"): raise Refuse("MODE_INVALID")
    summary = (marker or {}).get("summary") or op.get("summary")
    if not summary: raise Refuse("NO_SUMMARY")
    desc = summary
    if op.get("description") and op["description"] != summary: desc = summary + "\n\n" + op["description"]
    props, req, seen = {}, [], {}
    params = op.get("parameters", [])
    for p in params:
        if p["in"] in ("header", "cookie"):
            if p.get("required"): raise Refuse("HEADER_PARAMETER")
    for where in ("path", "query"):
        for p in params:
            if p["in"] != where: continue
            if p["name"] in props: raise Refuse("NAME_CLASH")
            sch = model_schema(p["schema"], comps, frozenset())
            if p.get("description") and "description" not in sch: sch["description"] = p["description"]
            props[p["name"]] = sch
            if p.get("required"): req.append(p["name"])
    body = op.get("requestBody")
    if body:
        if "body" in props: raise Refuse("NAME_CLASH")
        sch = model_schema(next(iter(body["content"].values()))["schema"], comps, frozenset())
        if body.get("description") and "description" not in sch: sch["description"] = body["description"]
        props["body"] = sch
        if body.get("required"): req.append("body")
    name = tool_name((marker or {}).get("name") or snake(op["operationId"]))
    return {"name": name, "description": desc, "mode": mode,
            "destructive": bool((marker or {}).get("destructive")) or method == "DELETE",
            "source": "openapi", "exposedBy": "marked" if marker else "all-reads",
            "operationId": op["operationId"], "method": method, "path": path,
            "inputSchema": {"type": "object", "properties": props, "required": req, "additionalProperties": False},
            "authorities": op["x-egradx-authorities"], "access": op.get("x-egradx-access", []), "tags": op.get("tags", [])}

def catalog(doc, expose):
    tools, refused = [], []
    comps = doc.get("components", {}).get("schemas", {})
    for path, item in doc["paths"].items():
        for m in ("get", "post", "put", "patch", "delete"):
            if m not in item: continue
            op = item[m]
            try:
                t = build_tool(path, m.upper(), op, comps, expose)
                if t: tools.append(t)
            except Refuse as r:
                refused.append({"operationId": op["operationId"], "reason": str(r)})
    names = {}
    for t in tools: names[t["name"]] = names.get(t["name"], 0) + 1
    for t in [t for t in tools if names[t["name"]] > 1]:
        refused.append({"operationId": t["operationId"], "reason": "NAME_TAKEN"})
    tools = sorted([t for t in tools if names[t["name"]] == 1], key=lambda t: t["name"])
    refused.sort(key=lambda r: r["operationId"])
    return {"tools": tools, "refused": refused}

A = lambda all_=(), any_=(): {"all": list(all_), "any": list(any_)}
CUSTOMER = {"type": "object", "required": ["name", "email"], "properties": {
    "id": {"type": "string", "format": "uuid", "readOnly": True},
    "name": {"type": "string", "minLength": 1, "maxLength": 200, "description": "The customer's name"},
    "email": {"type": "string", "format": "email"},
    "phone": {"type": ["string", "null"], "pattern": "^[+0-9 ]+$"},
    "tier": {"type": "string", "enum": ["standard", "gold"], "default": "standard"},
    "address": {"anyOf": [{"$ref": "#/components/schemas/Address"}, {"type": "null"}]}}}
ADDRESS = {"type": "object", "required": ["city"], "properties": {"line1": {"type": "string", "title": "Line 1"}, "city": {"type": "string"}, "postcode": {"type": "string", "example": "411001"}}}
ts_cases = [
 ("a read tool from GET with query parameters", "opt-in", {"paths": {"/api/customers": {"get": {
   "operationId": "searchCustomers", "summary": "Search customers", "tags": ["customers"],
   "x-egradx-assistant": {"mode": "read", "summary": "Search customers by name or email"},
   "x-egradx-authorities": A(["customer.read"]),
   "parameters": [
     {"in": "query", "name": "q", "required": True, "description": "Part of a name or an email", "schema": {"type": "string", "maxLength": 100}},
     {"in": "query", "name": "page", "schema": {"type": "integer", "format": "int32", "minimum": 0, "default": 0}},
     {"in": "query", "name": "createdAfter", "schema": {"type": "string", "format": "date-time"}},
     {"in": "header", "name": "X-Request-ID", "schema": {"type": "string"}}]}}}}),
 ("a confirm tool: path, body by $ref, the record rule", "opt-in", {"paths": {"/api/orders/{id}/cancel": {"patch": {
   "operationId": "cancelOrder", "summary": "Cancel order", "description": "Cancels an order that has not shipped.", "tags": ["orders"],
   "x-egradx-assistant": {"mode": "confirm", "summary": "Cancel an order"},
   "x-egradx-authorities": A(), "x-egradx-access": [{"type": "order", "idParam": "id", "action": "cancel", "authority": "order.cancel"}],
   "parameters": [{"in": "path", "name": "id", "required": True, "schema": {"type": "string", "format": "uuid"}}],
   "requestBody": {"required": True, "content": {"application/json": {"schema": {"$ref": "#/components/schemas/CancelRequest"}}}}}}},
   "components": {"schemas": {"CancelRequest": {"type": "object", "required": ["reason"], "properties": {
     "reason": {"type": "string", "maxLength": 500}, "notifyCustomer": {"type": "boolean", "default": True}}}}}}),
 ("a body with readOnly, nullable $ref, enum and dropped constraints", "opt-in", {"paths": {"/api/customers": {"post": {
   "operationId": "createCustomer", "summary": "Create a customer", "tags": ["customers"],
   "x-egradx-assistant": {"mode": "confirm"}, "x-egradx-authorities": A(["customer.write"]),
   "requestBody": {"required": True, "description": "The new customer", "content": {"application/json": {"schema": {"$ref": "#/components/schemas/Customer"}}}}}}},
   "components": {"schemas": {"Customer": CUSTOMER, "Address": ADDRESS}}}),
 ("DELETE is destructive", "opt-in", {"paths": {"/api/customers/{id}": {"delete": {
   "operationId": "deleteCustomer", "summary": "Delete a customer", "x-egradx-assistant": {"mode": "confirm"},
   "x-egradx-authorities": A(["customer.delete"]),
   "parameters": [{"in": "path", "name": "id", "required": True, "schema": {"type": "string", "format": "uuid"}}]}}}}),
 ("a name from the marker, destructive marked, an array body", "opt-in", {"paths": {"/api/inventory/adjustments": {"post": {
   "operationId": "postAdjustments", "summary": "Adjust stock", "tags": ["inventory"],
   "x-egradx-assistant": {"mode": "confirm", "name": "adjust_stock", "destructive": True},
   "x-egradx-authorities": A(["inventory.update"]),
   "requestBody": {"required": True, "content": {"application/json": {"schema": {"type": "array", "items": {"type": "object", "required": ["sku", "delta"], "properties": {
     "sku": {"type": "string"}, "delta": {"type": "integer", "format": "int64"}, "warehouseId": {"type": "string", "format": "uuid"}}}}}}}}}}}),
 ("snake case: acronyms, digits, other characters", "opt-in", {"paths": {
   "/api/orders/{id}/status": {"get": {"operationId": "getHTTPStatusForOrder", "summary": "The order's delivery status",
     "x-egradx-assistant": {"mode": "read"}, "x-egradx-authorities": A(["order.read"]),
     "parameters": [{"in": "path", "name": "id", "required": True, "schema": {"type": "string"}}]}},
   "/api/audit/actions": {"get": {"operationId": "actions_1", "summary": "List the actions", "x-egradx-assistant": {"mode": "read"}, "x-egradx-authorities": A()}},
   "/api/orders/v2": {"get": {"operationId": "list.orders v2", "summary": "List orders", "x-egradx-assistant": {"mode": "read"}, "x-egradx-authorities": A(["order.read"])}},
   "/api/sku": {"get": {"operationId": "findSKU2ByEANCode", "summary": "Find a product by EAN", "x-egradx-assistant": {"mode": "read"}, "x-egradx-authorities": A(["product.read"])}}}}),
 ("a name over 64 characters", "opt-in", {"paths": {"/api/reports/x": {"get": {
   "operationId": "listEveryOpenOrderForTheCustomerAndTheWarehouseAndTheRegionOfTheCurrentQuarter",
   "summary": "A long report", "x-egradx-assistant": {"mode": "read"}, "x-egradx-authorities": A(["report.read"])}}}}),
 ("read on POST needs safe", "opt-in", {"paths": {
   "/api/orders/search": {"post": {"operationId": "searchOrders", "summary": "Search orders", "x-egradx-assistant": {"mode": "read", "safe": True},
     "x-egradx-authorities": A(["order.read"]),
     "requestBody": {"required": False, "content": {"application/json": {"schema": {"type": "object", "properties": {"customer": {"type": "string"}, "minTotal": {"type": "number", "minimum": 0}}}}}}}},
   "/api/orders/recalculate": {"post": {"operationId": "recalculateOrders", "summary": "Recalculate totals", "x-egradx-assistant": {"mode": "read"}, "x-egradx-authorities": A(["order.manage"])}}}}),
 ("refusals: no summary, unreadable guard, SDK path, required header", "opt-in", {"paths": {
   "/api/a": {"get": {"operationId": "noSummary", "x-egradx-assistant": {"mode": "read"}, "x-egradx-authorities": A()}},
   "/api/b": {"get": {"operationId": "unreadableGuard", "summary": "B", "x-egradx-assistant": {"mode": "read"}}},
   "/egradx/notifications": {"get": {"operationId": "myNotifications", "summary": "My notifications", "x-egradx-assistant": {"mode": "read"}, "x-egradx-authorities": A()}},
   "/api/c": {"post": {"operationId": "needsHeader", "summary": "C", "x-egradx-assistant": {"mode": "confirm"}, "x-egradx-authorities": A(),
     "parameters": [{"in": "header", "name": "Idempotency-Key", "required": True, "schema": {"type": "string"}}]}},
   "/api/d": {"delete": {"operationId": "neverDelete", "summary": "D", "x-egradx-assistant": {"mode": "never"}, "x-egradx-authorities": A()}}}}),
 ("refusals: recursive, oneOf, allOf, free-form object, name clashes", "opt-in", {"paths": {
   "/api/tree": {"post": {"operationId": "saveTree", "summary": "Save a tree", "x-egradx-assistant": {"mode": "confirm"}, "x-egradx-authorities": A(),
     "requestBody": {"required": True, "content": {"application/json": {"schema": {"$ref": "#/components/schemas/Node"}}}}}},
   "/api/pay": {"post": {"operationId": "pay", "summary": "Pay", "x-egradx-assistant": {"mode": "confirm"}, "x-egradx-authorities": A(),
     "requestBody": {"required": True, "content": {"application/json": {"schema": {"oneOf": [{"$ref": "#/components/schemas/Card"}, {"$ref": "#/components/schemas/Bank"}]}}}}}},
   "/api/merge": {"post": {"operationId": "mergeThings", "summary": "Merge", "x-egradx-assistant": {"mode": "confirm"}, "x-egradx-authorities": A(),
     "requestBody": {"required": True, "content": {"application/json": {"schema": {"allOf": [{"$ref": "#/components/schemas/Card"}]}}}}}},
   "/api/notes/{id}": {"put": {"operationId": "putNoteJson", "summary": "Store any JSON", "x-egradx-assistant": {"mode": "confirm"}, "x-egradx-authorities": A(),
     "parameters": [{"in": "path", "name": "id", "required": True, "schema": {"type": "string"}}],
     "requestBody": {"required": True, "content": {"application/json": {"schema": {"type": "object"}}}}}},
   "/api/things/{id}": {"get": {"operationId": "clash", "summary": "Clash", "x-egradx-assistant": {"mode": "read"}, "x-egradx-authorities": A(),
     "parameters": [{"in": "path", "name": "id", "required": True, "schema": {"type": "string"}}, {"in": "query", "name": "id", "schema": {"type": "string"}}]}},
   "/api/boxes": {"post": {"operationId": "bodyClash", "summary": "Body clash", "x-egradx-assistant": {"mode": "confirm"}, "x-egradx-authorities": A(),
     "parameters": [{"in": "query", "name": "body", "schema": {"type": "string"}}],
     "requestBody": {"content": {"application/json": {"schema": {"type": "object", "properties": {"size": {"type": "integer"}}}}}}}}},
   "components": {"schemas": {
     "Node": {"type": "object", "properties": {"name": {"type": "string"}, "children": {"type": "array", "items": {"$ref": "#/components/schemas/Node"}}}},
     "Card": {"type": "object", "properties": {"number": {"type": "string"}}},
     "Bank": {"type": "object", "properties": {"iban": {"type": "string"}}}}}}),
 ("two operations with the same name are both refused", "opt-in", {"paths": {
   "/api/orders": {"get": {"operationId": "listOrders", "summary": "List orders", "x-egradx-assistant": {"mode": "read"}, "x-egradx-authorities": A(["order.read"])}},
   "/api/v2/orders": {"get": {"operationId": "listOrders_1", "summary": "List orders (v2)", "x-egradx-assistant": {"mode": "read", "name": "list_orders"}, "x-egradx-authorities": A(["order.read"])}},
   "/api/products": {"get": {"operationId": "listProducts", "summary": "List products", "x-egradx-assistant": {"mode": "read"}, "x-egradx-authorities": A(["product.read"])}}}}),
 ("all reads: unmarked GETs become read tools; never and unreadable guards don't", "all-reads", {"paths": {
   "/api/warehouses": {"get": {"operationId": "listWarehouses", "summary": "List warehouses", "tags": ["inventory"], "x-egradx-authorities": A(["warehouse.read"])},
                       "post": {"operationId": "createWarehouse", "summary": "Create a warehouse", "x-egradx-authorities": A(["warehouse.write"])}},
   "/api/secrets": {"get": {"operationId": "listSecrets", "summary": "List secrets", "x-egradx-assistant": {"mode": "never"}, "x-egradx-authorities": A(["secret.read"])}},
   "/api/health": {"get": {"operationId": "health", "summary": "Health"}},
   "/egradx/audit/events": {"get": {"operationId": "events_1", "summary": "Audit records", "x-egradx-authorities": A(["egradx.audit.read"])}}}}),
 ("the same document without all reads", "opt-in", {"paths": {
   "/api/warehouses": {"get": {"operationId": "listWarehouses", "summary": "List warehouses", "tags": ["inventory"], "x-egradx-authorities": A(["warehouse.read"])},
                       "post": {"operationId": "createWarehouse", "summary": "Create a warehouse", "x-egradx-authorities": A(["warehouse.write"])}},
   "/api/health": {"get": {"operationId": "health", "summary": "Health"}}}}),
]
cases = []
for name, expose, doc in ts_cases:
    cases.append({"name": name, "expose": expose, "openapi": doc, **catalog(doc, expose)})
write("assistant-tool-schema.json", {
    "description": "Building the tool catalog from an OpenAPI document carrying the x-egradx-* extensions (contracts/assistant/README.md, section 3; tool-manifest.schema.json). Each case: 'expose' (egradx.assistant.tools.expose: opt-in or all-reads) and 'openapi' (paths and components only) give 'tools' (sorted by name, compared as JSON) and 'refused' (sorted by operationId; the SDK reports each at startup). Refusal reasons: GUARD_UNREADABLE (no x-egradx-authorities), NO_SUMMARY, MODE_INVALID (read on a non-GET without safe), SDK_PATH (marked, under /egradx/; unmarked ones there are never candidates, even under all-reads), HEADER_PARAMETER (a required header or cookie parameter), NAME_CLASH, RECURSIVE_SCHEMA, UNSUPPORTED_SCHEMA (oneOf, allOf, an anyOf other than one schema and null, an object without properties), NAME_TAKEN (both operations). Formats kept: date-time, date, time, duration, email, hostname, uri, uuid, ipv4, ipv6; others (int32, int64) are dropped like minLength, maxLength, minimum, pattern, default, title, example, readOnly and writeOnly. readOnly properties are left out of the input. Parameter and request body descriptions become the property's description when its schema has none.",
    "cases": cases,
})

# ---------------------------------------------------------------- permission filter
def t(name, mode, all_=(), any_=(), access=(), tags=(), exposed="marked"):
    return {"name": name, "mode": mode, "authorities": A(sorted(all_), sorted(any_)),
            "access": [{"type": a.split(".")[0], "idParam": "id", "action": a.split(".", 1)[1], "authority": a} for a in access],
            "tags": list(tags), "exposedBy": exposed}
CAT = [
    t("search_customers", "read", ["customer.read"], tags=["customers"]),
    t("create_customer", "confirm", ["customer.write"], tags=["customers"]),
    t("search_orders", "read", ["order.read"], tags=["orders"]),
    t("cancel_order", "confirm", access=["order.cancel"], tags=["orders"]),
    t("adjust_stock", "confirm", ["inventory.update"], tags=["inventory"]),
    t("list_warehouses", "read", ["warehouse.read"], tags=["inventory"], exposed="all-reads"),
    t("list_products", "read", any_=["product.read", "product.write"], tags=["products"], exposed="all-reads"),
    t("my_summary", "read", tags=[]),
    t("sales_report", "read", ["report.read"], any_=["region.east", "region.north"], tags=["reports"]),
]
def visible(c):
    app, org, caller = c["app"], c["organization"], c["caller"]
    if not app["enabled"] or not org["enabled"] or "egradx.assistant.use" not in caller: return []
    out = []
    for tool in CAT:
        if tool["exposedBy"] == "all-reads" and app["expose"] != "all-reads": continue
        a = tool["authorities"]
        if not all(x in caller for x in a["all"]): continue
        if a["any"] and not any(x in caller for x in a["any"]): continue
        if not all(x["authority"] in caller for x in tool["access"]): continue
        names = {tool["name"]} | {"tag:" + g for g in tool["tags"]}
        if org["allowTools"] is not None and not names & set(org["allowTools"]): continue
        if names & set(org["denyTools"]) or names & set(app["denyTools"]): continue
        if not org["writesAllowed"] and tool["mode"] == "confirm": continue
        out.append(tool["name"])
    return sorted(out)
APP = {"enabled": True, "expose": "opt-in", "denyTools": []}
ORG = {"enabled": True, "allowTools": None, "denyTools": [], "writesAllowed": True}
USE = "egradx.assistant.use"
SALES = [USE, "customer.read", "customer.write", "order.read", "order.cancel", "product.read"]
VIEWER = [USE, "customer.read", "order.read", "product.read", "warehouse.read"]
ADMIN = [USE, "customer.read", "customer.write", "order.read", "order.cancel", "inventory.update", "warehouse.read", "product.write", "report.read", "region.north"]
fc = [
 ("sales user, opt-in", APP, ORG, SALES),
 ("sales user, all reads", {**APP, "expose": "all-reads"}, ORG, SALES),
 ("viewer never sees writes, opt-in", APP, ORG, VIEWER),
 ("viewer, all reads", {**APP, "expose": "all-reads"}, ORG, VIEWER),
 ("administrator, all reads", {**APP, "expose": "all-reads"}, ORG, ADMIN),
 ("any-of not held: no sales report", APP, ORG, [USE, "report.read", "region.south"]),
 ("without egradx.assistant.use: nothing", APP, ORG, [x for x in ADMIN if x != USE]),
 ("organization switched off: nothing", APP, {**ORG, "enabled": False}, ADMIN),
 ("app switched off: nothing", {**APP, "enabled": False}, ORG, ADMIN),
 ("organization allow-list by name and tag", {**APP, "expose": "all-reads"}, {**ORG, "allowTools": ["search_customers", "tag:inventory"]}, ADMIN),
 ("organization deny-list by tag", APP, {**ORG, "denyTools": ["tag:orders"]}, ADMIN),
 ("app deny-list wins over an allow-list", APP, {**ORG, "allowTools": ["cancel_order", "search_orders"]}, ADMIN),
 ("writes not allowed: read only", {**APP, "expose": "all-reads"}, {**ORG, "writesAllowed": False}, ADMIN),
 ("an empty allow-list allows nothing", APP, {**ORG, "allowTools": []}, ADMIN),
 ("record rule authority missing: no cancel_order", APP, ORG, [USE, "order.read"]),
]
fcases = []
for name, app, org, caller in fc:
    if name.startswith("app deny-list"): app = {**app, "denyTools": ["cancel_order"]}
    c = {"name": name, "app": app, "organization": org, "caller": sorted(caller)}
    c["visible"] = visible(c); fcases.append(c)
write("assistant-permission-filter.json", {
    "description": "Which tools a caller sees on a turn (contracts/assistant/README.md, section 4): catalog × the caller's authorities × the app's expose switch × allow and deny lists × writes allowed. 'catalog' is built once; each case gives the app's settings (enabled, expose, denyTools), the organization's (enabled, allowTools: null for every tool, denyTools, writesAllowed) and the caller's live authorities, and 'visible': the tool names, sorted. An exposedBy all-reads tool counts only under expose all-reads. List entries are tool names or tag:<tag>.",
    "catalog": CAT, "cases": fcases})

# ---------------------------------------------------------------- confirmation
U1, U2 = "3f2c8a51-6d0e-4b7a-9c1f-2a4b6c8d0e11", "7a9b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c22"
O1, O2 = "11111111-2222-4333-8444-555555555555", "99999999-8888-4777-8666-555555555555"
S1, S2 = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff"
req = {"method": "PATCH", "path": "/api/orders/0b9e1c2a-1042-4f3e-9a7b-5c6d7e8f9a01/cancel", "query": {},
       "body": {"reason": "Customer asked by phone — wrong size", "notifyCustomer": True}}
req2 = {"method": "POST", "path": "/api/inventory/adjustments", "query": {"dryRun": ["false"], "warehouse": ["pune", "mumbai"]},
        "body": [{"sku": "SKU-1", "delta": -3}]}
req3 = {"method": "DELETE", "path": "/api/customers/5d7e9f1a-2b3c-4d5e-8f6a-7b8c9d0e1f2a", "query": {}, "body": None}
hashes = [{"request": r, "canonical": jcs(r), "requestHash": sha(jcs(r))} for r in (req, req2, req3)]
ACT = {"actionId": "c0ffee00-1234-4abc-8def-001122334455", "organizationId": O1, "userId": U1, "sessionId": S1,
       "request": req, "requestHash": sha(jcs(req)), "proposedAt": "2026-11-28T10:00:00Z", "expiresAt": "2026-11-28T10:10:00Z"}
me = {"organizationId": O1, "userId": U1, "sessionId": S1}
def step(op, at, who=me, **extra): return {"op": op, "at": at, "caller": who, **extra}
seqs = [
 ("confirm in time runs the stored request once", [step("confirm", "2026-11-28T10:03:00Z", expect={"status": 200, "outcome": "confirmed", "runs": req})]),
 ("confirm twice: the second is refused", [step("confirm", "2026-11-28T10:03:00Z", expect={"status": 200, "outcome": "confirmed", "runs": req}),
     step("confirm", "2026-11-28T10:03:01Z", expect={"status": 409, "errorCode": "ASSISTANT_ACTION_USED"})]),
 ("reject, then confirm is refused", [step("reject", "2026-11-28T10:01:00Z", expect={"status": 200, "outcome": "rejected"}),
     step("confirm", "2026-11-28T10:02:00Z", expect={"status": 409, "errorCode": "ASSISTANT_ACTION_USED"})]),
 ("one second before expiry still runs", [step("confirm", "2026-11-28T10:09:59Z", expect={"status": 200, "outcome": "confirmed", "runs": req})]),
 ("at expiresAt it has expired", [step("confirm", "2026-11-28T10:10:00Z", expect={"status": 410, "errorCode": "ASSISTANT_ACTION_EXPIRED", "becomes": "expired"}),
     step("confirm", "2026-11-28T10:10:01Z", expect={"status": 409, "errorCode": "ASSISTANT_ACTION_USED"})]),
 ("reject after expiry", [step("reject", "2026-11-28T11:00:00Z", expect={"status": 410, "errorCode": "ASSISTANT_ACTION_EXPIRED", "becomes": "expired"})]),
 ("another user of the same organization", [step("confirm", "2026-11-28T10:03:00Z", {**me, "userId": U2}, expect={"status": 404, "errorCode": "NOT_FOUND"}),
     step("confirm", "2026-11-28T10:04:00Z", expect={"status": 200, "outcome": "confirmed", "runs": req})]),
 ("the same user in another organization", [step("confirm", "2026-11-28T10:03:00Z", {**me, "organizationId": O2}, expect={"status": 404, "errorCode": "NOT_FOUND"})]),
 ("the same user in another session", [step("confirm", "2026-11-28T10:03:00Z", {**me, "sessionId": S2}, expect={"status": 404, "errorCode": "NOT_FOUND"})]),
 ("an unknown action id", [step("confirm", "2026-11-28T10:03:00Z", actionId="00000000-0000-4000-8000-000000000000", expect={"status": 404, "errorCode": "NOT_FOUND"})]),
 ("the stored request was changed", [step("confirm", "2026-11-28T10:03:00Z", tamper={"body": {"reason": "Customer asked by phone — wrong size", "notifyCustomer": False}},
     expect={"status": 409, "errorCode": "ASSISTANT_ACTION_CHANGED", "becomes": "failed"})]),
 ("used beats expired", [step("confirm", "2026-11-28T10:05:00Z", expect={"status": 200, "outcome": "confirmed", "runs": req}),
     step("reject", "2026-11-28T10:20:00Z", expect={"status": 409, "errorCode": "ASSISTANT_ACTION_USED"})]),
 ("the API refuses the stored request", [step("confirm", "2026-11-28T10:03:00Z", apiAnswers={"status": 403, "errorCode": "ACCESS_DENIED"},
     expect={"status": 200, "outcome": "failed", "errorCode": "ACCESS_DENIED", "runs": req})]),
]
write("assistant-confirmation.json", {
    "description": "The confirmation protocol (contracts/assistant/README.md, section 5). 'hashes': requestHash = sha256 (lower-case hex) of the RFC 8785 JSON of {method, path, query, body}, query being an object of name to list of values ('canonical' is that JSON). 'action': one pending action, proposed at proposedAt, expiring 600 seconds later. Each sequence starts from that action, pending; each step is confirm or reject at 'at' by 'caller' (organization, user, session), optionally for another 'actionId', with the stored row's request changed by 'tamper' first, or with the API answering 'apiAnswers' when the request runs. 'expect': the HTTP status, then either the outcome (with 'runs': exactly the request sent, sent once) or the error code, and 'becomes' when the refusal also changes the action's status. Checks run in this order: binding (NOT_FOUND), still pending (ASSISTANT_ACTION_USED), not expired (ASSISTANT_ACTION_EXPIRED: now >= expiresAt), hash (ASSISTANT_ACTION_CHANGED).",
    "hashes": hashes, "action": ACT,
    "sequences": [{"name": n, "steps": s} for n, s in seqs]})

# ---------------------------------------------------------------- call marker
PASS = "correct horse battery staple"
mkey = hmac.new(PASS.encode(), b"egradx-assistant-call-marker/1", hashlib.sha256).digest()
CONV, CALL = "4e5f6a7b-8c9d-4e0f-a1b2-c3d4e5f6a7b8", "toolu_01AbCdEf"
def sign(key, user, org, conv, call, method, target, at):
    msg = "\n".join(["egradx-assistant-call/1", user, org, conv, call, method.upper(), target, str(at)])
    return base64.urlsafe_b64encode(hmac.new(key, msg.encode(), hashlib.sha256).digest()).rstrip(b"=").decode(), msg
AT = 1795860000
sig, msg = sign(mkey, U1, O1, CONV, CALL, "PATCH", "/api/orders/1042/cancel?notify=true", AT)
marker = f"v1.{CALL}.{AT}.{sig}"
base = {"via": "assistant", "viaRef": CONV, "marker": marker, "caller": {"userId": U1, "organizationId": O1},
        "method": "PATCH", "target": "/api/orders/1042/cancel?notify=true", "now": AT + 5}
def mc(name, honoured, **chg): return {"name": name, **{**base, **chg}, "honoured": honoured}
sec = bytes.fromhex("00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff")
sig2, _ = sign(sec, U1, O1, CONV, CALL, "GET", "/api/customers?q=acme&page=0", AT)
mcases = [
 mc("verifies", True),
 mc("120 seconds old still verifies", True, now=AT + 120),
 mc("121 seconds old is ignored", False, now=AT + 121),
 mc("30 seconds ahead verifies", True, now=AT - 30),
 mc("31 seconds ahead is ignored", False, now=AT - 31),
 mc("another signed-in user", False, caller={"userId": U2, "organizationId": O1}),
 mc("another organization", False, caller={"userId": U1, "organizationId": O2}),
 mc("another method", False, method="POST"),
 mc("another query", False, target="/api/orders/1042/cancel?notify=false"),
 mc("another conversation in X-Egradx-Via-Ref", False, viaRef="00000000-0000-4000-8000-000000000000"),
 mc("a changed signature", False, marker=f"v1.{CALL}.{AT}.{('A' if sig[0] != 'A' else 'B') + sig[1:]}"),
 mc("an unknown marker version", False, marker=f"v2.{CALL}.{AT}.{sig}"),
 mc("X-Egradx-Via is not assistant", False, via="assistant-job"),
 mc("no marker", False, marker=None),
 {**mc("the configured secret instead of the derived key", True, marker=f"v1.{CALL}.{AT}.{sig2}", method="GET", target="/api/customers?q=acme&page=0"), "secretHex": sec.hex()},
]
# MCP calls (section 6, "via mcp"): the same marker, X-Egradx-Via: mcp and a ref "mcp:<id>". The ref is signed, so the
# label is bound to it: mcp only with an mcp: ref, assistant never with one. Kept apart from 'cases' so SDKs that do
# not serve MCP yet are not held to it.
MREF = "mcp:7c1d2e3f-4a5b-4c6d-8e7f-90a1b2c3d4e5"
sig3, _ = sign(mkey, U1, O1, MREF, CALL, "GET", "/api/orders/1042", AT)
mbase = {**base, "via": "mcp", "viaRef": MREF, "marker": f"v1.{CALL}.{AT}.{sig3}", "method": "GET", "target": "/api/orders/1042"}
def mcpc(name, honoured, **chg): return {"name": name, **{**mbase, **chg}, "honoured": honoured}
mcp_cases = [
 mcpc("an MCP call verifies as mcp", True),
 mcpc("an MCP call's ref is signed: another ref is ignored", False, viaRef="mcp:00000000-0000-4000-8000-000000000000"),
 mcpc("an mcp: ref cannot be relabelled assistant", False, via="assistant"),
 mcpc("mcp needs an mcp: ref", False, viaRef=CONV, marker=f"v1.{CALL}.{AT}.{sign(mkey, U1, O1, CONV, CALL, 'GET', '/api/orders/1042', AT)[0]}"),
 mcpc("an MCP call 121 seconds old is ignored", False, now=AT + 121),
]
write("assistant-call-marker.json", {
    "description": "The assistant call marker (contracts/assistant/README.md, section 6). The key: HMAC-SHA256 with the UTF-8 of 'passphrase' (egradx.security.crypto.passphrase) as key over 'egradx-assistant-call-marker/1' ('derivedKeyHex'); or, when a case has 'secretHex', those bytes (egradx.assistant.call-marker.secret, hex-decoded). 'signingInput' shows the LF-joined lines for the first case; the marker is v1.<callId>.<issuedAt>.<base64url HMAC-SHA256 without padding>. Each case: the headers (via, viaRef, marker; null: absent), the signed-in caller, the request's method and target, the server's 'now' (Unix seconds), and whether via and viaRef are 'honoured'. Not honoured means ignored: the request runs as the user's own and is audited without via. 'mcpCases' (an SDK serving MCP, egradx-assistant-mcp): X-Egradx-Via 'mcp' with a ref 'mcp:<id>', honoured as via mcp; 'mcp' needs an 'mcp:' ref and 'assistant' never has one, so the signed ref binds the label.",
    "passphrase": PASS, "derivedKeyHex": mkey.hex(), "conversationId": CONV, "callId": CALL, "issuedAt": AT,
    "signingInput": msg, "cases": mcases, "mcpCases": mcp_cases})

# ---------------------------------------------------------------- resolution
USER_MSG = "The assistant isn't set up for your organization yet. Ask your administrator."
ADMIN_MSG = "Choose a provider and model, and add your organization's key, under Administration → Assistant."
PROV_NAME = {"anthropic": "Anthropic", "openai": "OpenAI", "azure-openai": "Azure OpenAI", "ollama": "Ollama", "ione-ai-gateway": "ione-ai-gateway"}
ENDPOINT_REQUIRED = {"azure-openai", "ione-ai-gateway"}  # P3: no address of their own
def refused_msg(p): return f"Your organization's {PROV_NAME[p]} key was refused (invalid or revoked). An administrator can replace it under Administration → Assistant."
def resolve(app, org):
    if org.get("provider"): prov, chat, light = org["provider"], org["chatModel"], org.get("lightModel")
    elif app.get("provider"): prov, chat, light = app["provider"], app["chatModel"], app.get("lightModel")
    else: return {"state": "not_configured", "reason": "no-model"}
    light = light or chat
    if prov not in app["providersEnabled"]: return {"state": "not_configured", "reason": "provider-not-enabled", "provider": prov}
    if prov == "ollama":
        if not app.get("endpoints", {}).get("ollama"): return {"state": "not_configured", "reason": "no-endpoint", "provider": prov}
        return {"state": "ready", "provider": prov, "chatModel": chat, "lightModel": light, "keySource": "none"}
    if prov in ENDPOINT_REQUIRED and not app.get("endpoints", {}).get(prov):
        return {"state": "not_configured", "reason": "no-endpoint", "provider": prov}
    okey = org.get("keys", {}).get(prov)
    if okey:
        if okey == "refused": return {"state": "key_refused", "provider": prov, "errorCode": "ASSISTANT_KEY_REFUSED", "message": refused_msg(prov)}
        return {"state": "ready", "provider": prov, "chatModel": chat, "lightModel": light, "keySource": "organization"}
    if prov in app.get("appKeys", []):
        allowed = app.get("appKeyModels")
        if allowed and (chat not in allowed or light not in allowed):
            return {"state": "not_configured", "reason": "model-not-allowed-on-app-key", "provider": prov}
        return {"state": "ready", "provider": prov, "chatModel": chat, "lightModel": light, "keySource": "app"}
    return {"state": "not_configured", "reason": "no-key", "provider": prov}
APPB = {"providersEnabled": ["anthropic", "openai", "ollama"], "appKeys": ["anthropic"], "provider": None, "chatModel": None, "lightModel": None, "appKeyModels": None, "endpoints": {}}
rc = [
 ("nothing chosen anywhere", APPB, {}),
 ("the app's model on the app's key", {**APPB, "provider": "anthropic", "chatModel": "claude-sonnet-5-5"}, {}),
 ("the organization's model on the app's key, its light model", APPB, {"provider": "anthropic", "chatModel": "claude-sonnet-5-5", "lightModel": "claude-haiku-5-5"}),
 ("the organization's own key wins over the app's", {**APPB, "provider": "anthropic", "chatModel": "claude-sonnet-5-5"}, {"keys": {"anthropic": "active"}}),
 ("a refused organization key does not fall back to the app's", {**APPB, "provider": "anthropic", "chatModel": "claude-sonnet-5-5"}, {"keys": {"anthropic": "refused"}}),
 ("no app key, the organization's own key", {**APPB, "appKeys": []}, {"provider": "anthropic", "chatModel": "claude-opus-5-5", "keys": {"anthropic": "active"}}),
 ("a model chosen, no key at all", {**APPB, "appKeys": []}, {"provider": "anthropic", "chatModel": "claude-sonnet-5-5"}),
 ("the organization's key for another provider doesn't count", {**APPB, "appKeys": []}, {"provider": "openai", "chatModel": "a-chat-model", "keys": {"anthropic": "active"}}),
 ("a provider the app doesn't enable", APPB, {"provider": "azure-openai", "chatModel": "a-deployment", "keys": {"azure-openai": "active"}}),
 ("a model not allowed on the app's key", {**APPB, "appKeyModels": ["claude-haiku-5-5", "claude-sonnet-5-5"]}, {"provider": "anthropic", "chatModel": "claude-opus-5-5"}),
 ("the light model must also be allowed on the app's key", {**APPB, "appKeyModels": ["claude-sonnet-5-5"]}, {"provider": "anthropic", "chatModel": "claude-sonnet-5-5", "lightModel": "claude-haiku-5-5"}),
 ("models outside the app-key list are fine on the organization's key", {**APPB, "appKeyModels": ["claude-haiku-5-5"]}, {"provider": "anthropic", "chatModel": "claude-opus-5-5", "keys": {"anthropic": "active"}}),
 ("ollama needs its endpoint, not a key", {**APPB, "endpoints": {"ollama": "http://ollama.internal:11434"}}, {"provider": "ollama", "chatModel": "a-local-model"}),
 ("ollama without an endpoint", APPB, {"provider": "ollama", "chatModel": "a-local-model"}),
 # P3: ione-ai-gateway and Azure OpenAI need the operator's endpoint as well as a key (the organization's or the app's).
 ("the gateway with its endpoint, on the app's key", {**APPB, "providersEnabled": ["anthropic", "ione-ai-gateway"], "appKeys": ["ione-ai-gateway"], "endpoints": {"ione-ai-gateway": "https://ai-gateway.internal/v1"}}, {"provider": "ione-ai-gateway", "chatModel": "claude-sonnet-5-5"}),
 ("the gateway with its endpoint, the organization's own key", {**APPB, "providersEnabled": ["ione-ai-gateway"], "appKeys": [], "endpoints": {"ione-ai-gateway": "https://ai-gateway.internal/v1"}}, {"provider": "ione-ai-gateway", "chatModel": "claude-sonnet-5-5", "keys": {"ione-ai-gateway": "active"}}),
 ("the gateway without an endpoint", {**APPB, "providersEnabled": ["ione-ai-gateway"], "appKeys": ["ione-ai-gateway"]}, {"provider": "ione-ai-gateway", "chatModel": "claude-sonnet-5-5"}),
 ("azure openai without an endpoint", {**APPB, "providersEnabled": ["azure-openai"], "appKeys": []}, {"provider": "azure-openai", "chatModel": "a-deployment", "keys": {"azure-openai": "active"}}),
 ("the gateway endpoint but no key", {**APPB, "providersEnabled": ["ione-ai-gateway"], "appKeys": [], "endpoints": {"ione-ai-gateway": "https://ai-gateway.internal/v1"}}, {"provider": "ione-ai-gateway", "chatModel": "claude-sonnet-5-5"}),
]
rcases = []
for name, app, org in rc:
    r = resolve(app, org)
    if r["state"] == "not_configured": r.update({"errorCode": "ASSISTANT_NOT_CONFIGURED", "userMessage": USER_MSG, "adminMessage": ADMIN_MSG})
    rcases.append({"name": name, "app": app, "organization": org, "expect": r})
write("assistant-resolution.json", {
    "description": "Provider, model and key resolution on every turn (contracts/assistant/README.md, section 7; design 7.5). 'app': providers.enabled, the providers with an app key (providers.<p>.api-key set; never the key), model.provider/chat/light, app-key.models (null: any), endpoints (providers.<p>.endpoint). 'organization': its provider, chatModel and lightModel (set together), and its own keys by provider with their status (active or refused). 'expect': state ready (provider, chatModel, lightModel falling back to chatModel, keySource organization, app or none), key_refused (ASSISTANT_KEY_REFUSED with its exact message; never retried on the app's key), or not_configured with the reason, ASSISTANT_NOT_CONFIGURED and the exact messages: userMessage for everyone, adminMessage for holders of egradx.assistant.manage or egradx.assistant.keys.manage.",
    "cases": rcases})

# ---------------------------------------------------------------- budgets
PRICES = {"claude-sonnet-5-5": {"input": 300, "output": 1500}, "claude-haiku-5-5": {"input": 100, "output": 500}}
def cost(m, i, o): p = PRICES[m]; return -(-(i * p["input"] + o * p["output"]) // 1_000_000)
def limits_for(cfg, org, source):
    if source == "app":
        orgl = cfg["organizationOverrides"].get(org, cfg["organizationBudget"])
        cap = cfg["organizationCaps"].get(org)
        if cap is not None: orgl = cap if orgl is None else min(orgl, cap)
        return [("app-key-total", cfg["appKeyBudget"], "appKeyTotal"), ("organization-on-app-key", orgl, "organizationOnAppKey")]
    return [("organization-key", cfg["organizationKeyBudgets"].get(org), "organizationKey")]
def budget_case(cfg, spend, turn):
    org, src = turn["organizationId"], turn["keySource"]
    lim = limits_for(cfg, org, src)
    for bname, l, sk in lim:
        if l is not None and spend[sk] >= l:
            return {"allowed": False, "errorCode": "ASSISTANT_BUDGET_REACHED", "budget": bname}
    c = cost(turn["model"], turn["inputTokens"], turn["outputTokens"])
    notices, after = [], {}
    for bname, l, sk in lim:
        before = spend[sk]; now = before + c; after[sk] = now
        if l is not None:
            if before * 100 < 80 * l <= now * 100 and now < l: notices.append({"notice": "budget.warning", "budget": bname})
            if before < l <= now: notices.append({"notice": "budget.reached", "budget": bname})
    return {"allowed": True, "costUnits": c, "spendAfter": after, "notices": notices}
OA = "11111111-2222-4333-8444-555555555555"; OB = "99999999-8888-4777-8666-555555555555"
CFG = {"appKeyBudget": 100000, "organizationBudget": 20000, "organizationOverrides": {OB: 50000}, "organizationCaps": {}, "organizationKeyBudgets": {OA: 30000}}
TURN = {"organizationId": OA, "keySource": "app", "model": "claude-sonnet-5-5", "inputTokens": 12000, "outputTokens": 800}
bc = [
 ("cost: ceil of the price sum", CFG, {"appKeyTotal": 0, "organizationOnAppKey": 0}, TURN),
 ("cost rounds a fraction up to one unit", CFG, {"appKeyTotal": 0, "organizationOnAppKey": 0}, {**TURN, "model": "claude-haiku-5-5", "inputTokens": 7, "outputTokens": 1}),
 ("the app key's total is reached", CFG, {"appKeyTotal": 100000, "organizationOnAppKey": 10}, TURN),
 ("the organization's budget on the app key is reached", CFG, {"appKeyTotal": 40000, "organizationOnAppKey": 20000}, TURN),
 ("one unit below a limit still starts, and ends above it", CFG, {"appKeyTotal": 40000, "organizationOnAppKey": 19999}, TURN),
 ("crossing 80% sends one warning", CFG, {"appKeyTotal": 40000, "organizationOnAppKey": 15998}, TURN),
 ("already past 80%: no second warning", CFG, {"appKeyTotal": 40000, "organizationOnAppKey": 16500}, TURN),
 ("a per-organization override", CFG, {"appKeyTotal": 40000, "organizationOnAppKey": 20000}, {**TURN, "organizationId": OB}),
 ("the organization's own cap lowers its limit", {**CFG, "organizationCaps": {OA: 5000}}, {"appKeyTotal": 0, "organizationOnAppKey": 5000}, TURN),
 ("a cap above the operator's limit doesn't raise it", {**CFG, "organizationCaps": {OA: 90000}}, {"appKeyTotal": 0, "organizationOnAppKey": 20000}, TURN),
 ("the organization's key has its own budget, apart from the app key's", CFG, {"organizationKey": 29990}, {**TURN, "keySource": "organization"}),
 ("the organization's key budget is reached", CFG, {"organizationKey": 30000}, {**TURN, "keySource": "organization"}),
 ("the organization's key without a budget: no limit", CFG, {"organizationKey": 10**9}, {**TURN, "organizationId": OB, "keySource": "organization"}),
 ("no app key total set: only the organization's limit", {**CFG, "appKeyBudget": None}, {"appKeyTotal": 10**9, "organizationOnAppKey": 100}, TURN),
 ("both app-key budgets cross 80% in one turn", {**CFG, "appKeyBudget": 25000}, {"appKeyTotal": 19998, "organizationOnAppKey": 15998}, TURN),
]
bcases = [{"name": n, "config": cfg, "spend": sp, "turn": tu, "expect": budget_case(cfg, sp, tu)} for n, cfg, sp, tu in bc]
write("assistant-budgets.json", {
    "description": "Budgets (contracts/assistant/README.md, section 8). 'prices': cost units per million tokens by model. A turn's cost is ceil((inputTokens × input + outputTokens × output) / 1000000). 'config': app-key.monthly-budget (appKeyBudget), app-key.organization-budget and its per-organization overrides, the organizations' own caps on the app key (lower only), and the organizations' own keys' budgets; null or absent means no limit. 'spend': this UTC month's spend so far on each budget that applies to the turn's key source. 'expect': refused before the turn (ASSISTANT_BUDGET_REACHED with the first budget reached, in the order app-key-total, organization-on-app-key; or organization-key), or allowed with the cost, the spend after, and the notices: budget.warning once when a spend crosses 80% and stays below the limit, budget.reached when it reaches the limit.",
    "prices": PRICES, "cases": bcases})

# ---------------------------------------------------------------- SSE
CONVID, TURNID = "4e5f6a7b-8c9d-4e0f-a1b2-c3d4e5f6a7b8", "5f6a7b8c-9d0e-4f1a-b2c3-d4e5f6a7b8c9"
def frame(ev, data): return f"event: {ev}\ndata: {jcs(data)}\n\n"
turn1 = [("turn.started", {"conversationId": CONVID, "turnId": TURNID}),
         ("tool.started", {"callId": "toolu_01", "tool": "search_orders", "summary": "Looking up open orders for ACME"}),
         ("tool.finished", {"callId": "toolu_01", "ok": True}),
         ("text.delta", {"text": "ACME has **2** open orders over 10k:\n\n"}),
         ("text.delta", {"text": "- [Order 1042](/orders/1042) — ₹12,40,000\n- Order \"1077\" \\ pending"}),
         ("citation", {"kind": "record", "label": "Order 1042", "href": "/orders/1042"}),
         ("suggestions", {"items": [{"label": "Cancel 1042", "prompt": "Cancel order 1042"}]}),
         ("usage", {"inputTokens": 5120, "outputTokens": 214, "costUnits": 2}),
         ("turn.finished", {"stopReason": "end_turn"})]
turn2 = [("turn.started", {"conversationId": CONVID, "turnId": TURNID}),
         ("action.proposed", {"actionId": "c0ffee00-1234-4abc-8def-001122334455", "tool": "cancel_order", "title": "Cancel an order",
             "target": {"type": "order", "id": "1042", "label": "Order 1042", "href": "/orders/1042"},
             "changes": [{"field": "status", "before": "open", "after": "cancelled"}, {"field": "reason", "after": "Wrong size"}],
             "destructive": False, "tainted": "Suggested after reading the customer note on 1042.", "expiresAt": "2026-11-28T10:10:00Z"}),
         ("turn.finished", {"stopReason": "action_proposed"})]
turn3 = [("turn.started", {"conversationId": CONVID, "turnId": TURNID}),
         ("tool.started", {"callId": "toolu_02", "tool": "cancel_order", "summary": "Cancelling order 1024"}),
         ("tool.finished", {"callId": "toolu_02", "ok": False, "errorCode": "ACCESS_DENIED"}),
         ("error", {"success": False, "error": {"code": "ASSISTANT_BUDGET_REACHED", "message": "Your organization's monthly assistant budget is used up.", "timestamp": "2026-11-28T10:00:05.000Z", "requestId": "req-1", "traceId": None, "details": {"budget": "organization-on-app-key"}}})]
streams = []
for name, evs in [("a read turn", turn1), ("a turn that proposes an action", turn2), ("a turn that fails", turn3)]:
    streams.append({"name": name, "events": [{"event": e, "data": d} for e, d in evs], "text": "".join(frame(e, d) for e, d in evs)})
parse = [
 {"name": "a keep-alive comment between events is skipped", "text": "event: text.delta\ndata: {\"text\":\"a\"}\n\n: keep-alive\n\nevent: text.delta\ndata: {\"text\":\"b\"}\n\n",
  "events": [{"event": "text.delta", "data": {"text": "a"}}, {"event": "text.delta", "data": {"text": "b"}}]},
 {"name": "an unknown event is passed on for the client to ignore", "text": "event: future.thing\ndata: {\"x\":1}\n\nevent: turn.finished\ndata: {\"stopReason\":\"end_turn\"}\n\n",
  "events": [{"event": "future.thing", "data": {"x": 1}}, {"event": "turn.finished", "data": {"stopReason": "end_turn"}}]},
 {"name": "CR LF line ends from a proxy are read alike", "text": "event: text.delta\r\ndata: {\"text\":\"a\"}\r\n\r\n",
  "events": [{"event": "text.delta", "data": {"text": "a"}}]},
 {"name": "a frame split across reads", "chunks": ["event: text.de", "lta\ndata: {\"te", "xt\":\"é\"}\n", "\n"],
  "events": [{"event": "text.delta", "data": {"text": "é"}}]},
]
write("assistant-sse.json", {
    "description": "SSE framing of a turn (contracts/assistant/README.md, section 9; contracts/schemas/assistant-events.json). 'streams': the events a server sends and the exact text it writes for them: 'event: <name>' LF 'data: <RFC 8785 JSON of data>' LF LF, UTF-8, no id or retry lines. Every SDK's server writes 'text' byte for byte. 'parse': what a client reads from text (or from 'chunks' arriving one after another, cut anywhere, even inside a UTF-8 character's bytes when read as bytes): comments are skipped, CR LF is read as LF, unknown events are returned for the caller to ignore; data compared as JSON.",
    "streams": streams, "parse": parse})

# ---------------------------------------------------------------- chunker
def cp_len(s): return len(s)
FENCE = re.compile(r"^(```|~~~)")
HEAD = re.compile(r"^(#{1,6}) (.*?)\s*#*\s*$")
def normalize(text):
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    if text.startswith("\ufeff"): text = text[1:]
    return text
def front_matter(text):
    meta = {}
    lines = text.split("\n")
    if lines and lines[0] == "---":
        for i in range(1, len(lines)):
            if lines[i] == "---":
                for l in lines[1:i]:
                    m = re.match(r"^([A-Za-z_][A-Za-z0-9_-]*):\s*(.*?)\s*$", l)
                    if m: meta[m.group(1)] = m.group(2)
                return meta, "\n".join(lines[i + 1:])
    return meta, text
def sections(body):
    out, path, cur, fence = [], [], [], None
    def flush():
        lines = cur[:]
        while lines and not lines[0].strip(): lines.pop(0)
        while lines and not lines[-1].strip(): lines.pop()
        if lines: out.append((list(path), "\n".join(lines)))
    for line in body.split("\n"):
        if fence is None and (m := HEAD.match(line)):
            flush(); cur = []
            level = len(m.group(1)); path[:] = path[:level - 1] if len(path) >= level else path
            while len(path) < level - 1: path.append("")
            path.append(m.group(2)); continue
        if FENCE.match(line):
            fence = None if fence is not None and line.startswith(fence) else (line[:3] if fence is None else fence)
        cur.append(line)
    flush()
    return [(tuple(p for p in path if p != ""), t) for path, t in out]
def blocks(text):
    out, cur, fence = [], [], None
    for line in text.split("\n"):
        if FENCE.match(line):
            fence = None if fence is not None and line.startswith(fence) else (line[:3] if fence is None else fence)
            cur.append(line); continue
        if fence is None and not line.strip():
            if cur: out.append("\n".join(cur)); cur = []
            continue
        cur.append(line)
    if cur: out.append("\n".join(cur))
    return out
def hard_split(b, maxc):
    parts = []
    while cp_len(b) > maxc:
        window = b[:maxc + 1]
        cut = max(window.rfind(" "), window.rfind("\n"))
        if cut <= 0:
            parts.append(b[:maxc]); b = b[maxc:]
        else:
            parts.append(b[:cut]); b = b[cut + 1:]
    if b: parts.append(b)
    return parts
def pack(body, maxc):
    if cp_len(body) <= maxc: return [body]
    pieces = []
    for b in blocks(body): pieces += hard_split(b, maxc) if cp_len(b) > maxc else [b]
    chunks, cur = [], None
    for p in pieces:
        if cur is None: cur = p
        elif cp_len(cur) + 2 + cp_len(p) <= maxc: cur = cur + "\n\n" + p
        else: chunks.append(cur); cur = p
    if cur is not None: chunks.append(cur)
    return chunks
def chunk(src, text, maxc, pages=None):
    out, ordinal = [], 0
    parts = [(None, text)] if pages is None else [(p["number"], p["text"]) for p in pages]
    norm_all = "".join(normalize(t) for _, t in parts) if pages else normalize(text)
    meta = {}
    for page, t in parts:
        t = normalize(t)
        if page is None or page == parts[0][0]:
            m, t = front_matter(t)
            meta = meta or m
        for path, body in sections(t):
            for c in pack(body, maxc):
                c = c.strip("\n")
                if not c.strip(): continue
                cid = sha("\n".join(["egradx-chunk/1", src.get("organizationId") or "", src["kind"], src["type"], src["id"], str(ordinal)]))
                out.append({"ordinal": ordinal, "id": cid, "headingPath": list(path), "page": page, "text": c, "contentHash": sha(c)})
                ordinal += 1
    auth = [a.strip() for a in meta.get("authority", "").split(",") if a.strip()]
    return {"sourceHash": sha(norm_all), "title": meta.get("title"), "requiredAuthorities": sorted(set(auth)), "chunks": out}
HELP = {"organizationId": None, "kind": "help", "type": "page", "id": "orders/cancel.md"}
FILE = {"organizationId": O1, "kind": "file", "type": "egradx_file", "id": "5d7e9f1a-2b3c-4d5e-8f6a-7b8c9d0e1f2a"}
long_para = " ".join(f"Word{i:03d}" for i in range(60))
ccases = [
 ("front matter, headings and their path", HELP, "---\ntitle: Cancelling an order\nauthority: order.read, order.cancel\n---\n# Orders\n\nOrders move from open to shipped.\n\n## Cancelling\n\nOpen the order and choose **Cancel**.\nYou need `order.cancel`.\n\n### After shipping\n\nA shipped order can't be cancelled; return it instead.\n\n## Refunds\n\nRefunds follow cancellation.\n", 1200),
 ("CR LF, a BOM, a heading with closing hashes and an empty section", HELP, "\ufeff# Stock ##\r\n\r\n## Counting\r\n\r\nCount every shelf.\r\n\r\n## Empty\r\n\r\n## Adjusting\r\nUse an adjustment.\r\n", 1200),
 ("a heading inside a fenced code block is text", HELP, "# Setup\n\nRun this:\n\n```bash\n# not a heading\necho ok\n```\n\nThen sign in.\n", 1200),
 ("a skipped heading level", HELP, "# Top\n\n### Deep\n\nDeep text.\n\n## Middle\n\nMiddle text.\n", 1200),
 ("text without headings", FILE, "Plain text with no headings.\n\nA second paragraph.", 1200),
 ("packing paragraphs up to maxChars", FILE, "# Policy\n\n" + "\n\n".join([f"Paragraph {i} says something about returns and refunds." for i in range(1, 8)]), 120),
 ("a paragraph longer than maxChars is cut at spaces", FILE, long_para, 100),
 ("no space to cut at", FILE, "x" * 250, 100),
 ("a fenced block stays whole when it fits", FILE, "Intro line.\n\n```\nline one\n\nline three\n```\n\nOutro line that is long enough to need a split here.", 50),
 ("code points, not UTF-16 units", FILE, "# Émojis\n\n" + "🙂" * 30 + " " + "é" * 30, 40),
 ("pages from an extractor: one run per page, ordinals continue", FILE, None, 1200),
]
chcases = []
for name, src, text, maxc in ccases:
    if text is None:
        pages = [{"number": 1, "text": "# Terms\n\nPayment within 30 days."}, {"number": 2, "text": "Late payments carry interest.\n\n## Disputes\n\nWrite to us."}]
        r = chunk(src, None, maxc, pages)
        chcases.append({"name": name, "source": src, "pages": pages, "maxChars": maxc, **r})
    else:
        chcases.append({"name": name, "source": src, "text": text, "maxChars": maxc, **chunk(src, text, maxc)})
write("assistant-chunker.json", {
    "description": "The EGRADX chunker, egradx-chunker/1 (contracts/assistant/README.md, section 10). Each case: a source (organizationId, null for app-wide; kind; type; id), 'text' (or 'pages', each chunked in turn with its number as the chunks' page; front matter is read from the first page only; the source hash is over the pages' normalized texts concatenated) and maxChars, giving the source's hash, its front-matter title and authorities (sorted), and the exact chunks: ordinal, id, headingPath, page (null for text), text, contentHash. A heading's text drops trailing spaces and a closing run of #; a skipped level leaves no empty entry in the path. Lengths are Unicode code points. Joined blocks are separated by one blank line; chunks never start or end with LF.",
    "chunkerVersion": "egradx-chunker/1", "cases": chcases})

# ---------------------------------------------------------------- retrieval gate
CORPUS = []
def ch(cid, org, kind, stype, sid, auth=()):
    CORPUS.append({"id": cid, "organizationId": org, "sourceKind": kind, "sourceType": stype, "sourceId": sid, "requiredAuthorities": list(auth)})
ch("help-orders", None, "help", "page", "orders.md")
ch("help-stock", None, "help", "page", "stock.md", ["inventory.read"])
ch("portal-errors", None, "devportal", "page", "reference/errors.md")
ch("a-file-policy", O1, "file", "egradx_file", "f-a-policy")
ch("a-file-hr", O1, "file", "egradx_file", "f-a-hr")
ch("a-kb-returns", O1, "record", "kb_article", "kb-a-1")
ch("a-kb-draft", O1, "record", "kb_article", "kb-a-2", ["kb.edit"])
ch("b-file-policy", O2, "file", "egradx_file", "f-b-policy")
ch("b-kb-returns", O2, "record", "kb_article", "kb-b-1")
ACCESS = {"files": {U1: ["f-a-policy"], U2: ["f-a-policy", "f-a-hr"], "u-b": ["f-b-policy"], "u-plat": []},
          "records": {U1: ["kb_article/kb-a-1"], U2: ["kb_article/kb-a-1", "kb_article/kb-a-2"], "u-b": ["kb_article/kb-b-1"], "u-plat": []}}
def gate(caller, org, candidates, limit):
    if not org["retrievalEnabled"]: return []
    by = {c["id"]: c for c in CORPUS}; out = []
    for cid in candidates:
        c = by[cid]
        if org["sources"] is not None and c["sourceKind"] not in org["sources"]: continue
        if c["organizationId"] is not None and c["organizationId"] != caller["organizationId"]: continue
        if not all(a in caller["authorities"] for a in c["requiredAuthorities"]): continue
        k = c["sourceKind"]
        if k in ("help", "devportal") and "egradx.assistant.use" not in caller["authorities"]: continue
        if k == "file" and c["sourceId"] not in ACCESS["files"][caller["userId"]]: continue
        if k == "record" and f'{c["sourceType"]}/{c["sourceId"]}' not in ACCESS["records"][caller["userId"]]: continue
        out.append(cid)
    return out[:limit]
ALLIDS = [c["id"] for c in CORPUS]
ON = {"retrievalEnabled": True, "sources": None}
callers = {
  "sales in A": {"userId": U1, "organizationId": O1, "authorities": [USE, "order.read"]},
  "manager in A": {"userId": U2, "organizationId": O1, "authorities": [USE, "inventory.read", "kb.edit", "order.read"]},
  "user in B": {"userId": "u-b", "organizationId": O2, "authorities": [USE, "inventory.read"]},
  "platform administrator signed into A": {"userId": "u-plat", "organizationId": O1, "authorities": [USE, "inventory.read", "kb.edit"]},
}
gc = [
 ("sales in A, every chunk offered (a broken pre-filter)", "sales in A", ON, ALLIDS, 10),
 ("manager in A, every chunk offered", "manager in A", ON, ALLIDS, 10),
 ("user in B, every chunk offered", "user in B", ON, ALLIDS, 10),
 ("a platform session sees its current organization only", "platform administrator signed into A", ON, ALLIDS, 10),
 ("candidate order is kept, then the limit", "manager in A", ON, list(reversed(ALLIDS)), 3),
 ("retrieval off for the organization", "manager in A", {"retrievalEnabled": False, "sources": None}, ALLIDS, 10),
 ("only help and file sources switched on", "manager in A", {"retrievalEnabled": True, "sources": ["help", "file"]}, ALLIDS, 10),
 ("without egradx.assistant.use, no help", "sales in A", ON, ["help-orders", "a-file-policy"], 10),
]
gcases = []
for name, who, org, cands, limit in gc:
    caller = callers[who]
    if name.startswith("without"): caller = {**caller, "authorities": ["order.read"]}
    gcases.append({"name": name, "caller": caller, "organization": org, "candidates": cands, "limit": limit, "kept": gate(caller, org, cands, limit)})
def rrf(lists):
    score = {}
    for l in lists:
        for i, cid in enumerate(l):
            score[cid] = score.get(cid, 0) + 1 / (60 + i + 1)
    return sorted(score, key=lambda c: (-score[c], c))
fusion = [
 {"name": "both rankings", "fullText": ["c3", "c1", "c2"], "vector": ["c1", "c4", "c3"]},
 {"name": "a tie is broken by id", "fullText": ["c9", "c2"], "vector": ["c2", "c9"]},
 {"name": "vector search unavailable: full text alone", "fullText": ["c5", "c6"], "vector": []},
]
for f in fusion: f["merged"] = rrf([f["fullText"], f["vector"]])
write("assistant-retrieval-gate.json", {
    "description": "The retrieval gate (contracts/assistant/README.md, section 10): after the framework's search, EGRADX re-checks every candidate chunk. 'corpus': the chunks. 'access': which files each user's file access policy lets them read, and which records can(type, id, 'read') allows (type/id). Each case: the caller (user, current organization, live authorities), the organization's retrieval switch and sources (null: every source), the candidates in the order the pipeline returned them (deliberately including other organizations' chunks), the limit, and 'kept': the exact chunk ids, in candidate order. 'fusion': reciprocal rank fusion of a full-text and a vector ranking, score sum of 1/(60 + rank) with ranks from 1, ties by id (byte order).",
    "corpus": CORPUS, "access": ACCESS, "cases": gcases, "fusion": fusion})

# ---------------------------------------------------------------- request order
# Written by hand: Java's controller binds a method's arguments (path, query, then body, in parameter order) before
# @PreAuthorize runs, so a malformed value is 400 whoever asks, and the guard answers only a well-formed request.
RID = "6f1c2a4e-9b0d-4c7e-8a35-2d4f6b8e1c90"
A = "/egradx/assistant"
BAD = lambda name, value: {"status": 400, "code": "INVALID_REQUEST", "message": f"Invalid value for '{name}': {value}"}
UNREADABLE = {"status": 400, "code": "INVALID_REQUEST", "message": "The request body could not be read"}
DENIED = {"status": 403, "code": "ACCESS_DENIED"}
def UNSUPPORTED(content_type):
    return {"status": 415, "code": "INVALID_REQUEST", "message": f"Content-Type '{content_type}' is not supported"}
def CONVERTED_NULL(name):
    return {"status": 400, "code": "INVALID_REQUEST", "message": f"Required URI template variable '{name}' for method parameter type UUID is present but converted to null"}
def missing(name, converted=False):
    return {"status": 400, "code": "INVALID_REQUEST", "message": f"Required request parameter '{name}' for method parameter type LocalDate is "
            + ("present but converted to null" if converted else "not present")}
order = [
 ("a malformed conversation id, not signed in", "GET", f"{A}/conversations/not-a-uuid", None, None, BAD("id", "not-a-uuid")),
 ("a malformed conversation id, signed in without the authority", "GET", f"{A}/conversations/not-a-uuid", None, [], BAD("id", "not-a-uuid")),
 ("a well-formed conversation id, signed in without the authority", "GET", f"{A}/conversations/{RID}", None, [], DENIED),
 ("deleting a malformed conversation id", "DELETE", f"{A}/conversations/123", None, [], BAD("id", "123")),
 ("confirming a malformed action id", "POST", f"{A}/actions/xyz/confirm", None, [], BAD("id", "xyz")),
 ("rejecting a malformed action id", "POST", f"{A}/actions/xyz/reject", None, [], BAD("id", "xyz")),
 ("a turn: the id is bound before the body", "POST", f"{A}/conversations/nope/messages", "{not json", [], BAD("id", "nope")),
 ("a turn: a body that is not JSON", "POST", f"{A}/conversations/{RID}/messages", "{not json", [], UNREADABLE),
 ("a turn: no body", "POST", f"{A}/conversations/{RID}/messages", None, [], UNREADABLE),
 ("a turn: a body that is not an object", "POST", f"{A}/conversations/{RID}/messages", "[1]", [], UNREADABLE),
 ("a turn: a well-formed request, without the authority", "POST", f"{A}/conversations/{RID}/messages", '{"text":"hi"}', [], DENIED),
 ("a list size that is not a number", "GET", f"{A}/conversations?size=abc", None, [], BAD("size", "abc")),
 ("an empty list size is the default", "GET", f"{A}/conversations?size=", None, [], DENIED),
 ("settings for a malformed organization id", "GET", f"{A}/organizations/org-1/settings", None, [], BAD("orgId", "org-1")),
 ("changing settings: the organization id before the body", "PUT", f"{A}/organizations/org-1/settings", "{not json", [], BAD("orgId", "org-1")),
 ("changing settings: a body that is not an object", "PUT", f"{A}/organizations/{RID}/settings", "[]", [], UNREADABLE),
 ("changing settings: a well-formed request, without the authority", "PUT", f"{A}/organizations/{RID}/settings", "{}", ["egradx.assistant.use"], DENIED),
 ("setting a key for a malformed organization id", "PUT", f"{A}/organizations/org-1/keys/anthropic", '{"apiKey":"placeholder"}', [], BAD("orgId", "org-1")),
 ("setting a key: no body", "PUT", f"{A}/organizations/{RID}/keys/anthropic", None, [], UNREADABLE),
 ("setting a key: the budget is checked by the method, after the guard", "PUT", f"{A}/organizations/{RID}/keys/anthropic", '{"monthlyBudget":"lots"}', [], DENIED),
 ("removing a key for a malformed organization id", "DELETE", f"{A}/organizations/org-1/keys/anthropic", None, [], BAD("orgId", "org-1")),
 ("testing a key for a malformed organization id", "POST", f"{A}/organizations/org-1/keys/anthropic/test", None, [], BAD("orgId", "org-1")),
 ("usage without from", "GET", f"{A}/usage?to=2026-11-30", None, [], missing("from")),
 ("usage with an empty from", "GET", f"{A}/usage?from=&to=2026-11-30", None, [], missing("from", True)),
 ("usage: from is bound before to and organizationId", "GET", f"{A}/usage?from=2026-13-01&to=x&organizationId=nope", None, [], BAD("from", "2026-13-01")),
 ("usage: a date that is not ISO", "GET", f"{A}/usage?from=20261101&to=2026-11-30", None, [], BAD("from", "20261101")),
 ("usage without to", "GET", f"{A}/usage?from=2026-11-01", None, [], missing("to")),
 ("usage for a malformed organization id", "GET", f"{A}/usage?from=2026-11-01&to=2026-11-30&organizationId=nope", None, [], BAD("organizationId", "nope")),
 ("usage: a well-formed request, without the authority", "GET", f"{A}/usage?from=2026-11-01&to=2026-11-30", None, [], DENIED),
 # A path or query UUID as Spring converts it (contracts/test-vectors/uuid-parse.json): trimmed, then java.util.UUID.fromString,
 # which takes forms other than 8-4-4-4-12; blank is "converted to null".
 ("a conversation id in a short form Java accepts", "GET", f"{A}/conversations/1-1-1-1-1", None, [], DENIED),
 ("a conversation id in capitals", "GET", f"{A}/conversations/{RID.upper()}", None, [], DENIED),
 ("a conversation id with spaces around it", "GET", f"{A}/conversations/%20{RID}%20", None, [], DENIED),
 ("a conversation id with a part too large", "GET", f"{A}/conversations/1-1-1-1-8000000000000000", None, [], BAD("id", "1-1-1-1-8000000000000000")),
 ("a conversation id longer than 36 characters", "GET", f"{A}/conversations/0{RID}", None, [], BAD("id", "0" + RID)),
 ("a conversation id of spaces", "GET", f"{A}/conversations/%20%20", None, [], CONVERTED_NULL("id")),
 ("usage for an organization id in a short form", "GET", f"{A}/usage?from=2026-11-01&to=2026-11-30&organizationId=a-b-c-d-e", None, [], DENIED),
 ("usage for an organization id of spaces: absent", "GET", f"{A}/usage?from=2026-11-01&to=2026-11-30&organizationId=%20", None, [], DENIED),
 # A JSON body is read only when it is sent as JSON: application/json or application/*+json, any parameters, any case.
 ("a turn: a JSON body without a Content-Type", "POST", f"{A}/conversations/{RID}/messages", '{"text":"hi"}', [], UNSUPPORTED("application/octet-stream"), None),
 ("a turn: a JSON body sent as text/plain", "POST", f"{A}/conversations/{RID}/messages", '{"text":"hi"}', [], UNSUPPORTED("text/plain;charset=UTF-8"), "text/plain"),
 ("a turn: text/plain with a charset", "POST", f"{A}/conversations/{RID}/messages", '{"text":"hi"}', [], UNSUPPORTED("text/plain;charset=UTF-8"), "text/plain; charset=UTF-8"),
 ("a turn: a body that is not JSON, sent as text/plain", "POST", f"{A}/conversations/{RID}/messages", "{not json", [], UNSUPPORTED("text/plain;charset=UTF-8"), "text/plain"),
 ("a turn: an empty body sent as text/plain", "POST", f"{A}/conversations/{RID}/messages", "", [], UNSUPPORTED("text/plain;charset=UTF-8"), "text/plain"),
 ("a turn: an empty body without a Content-Type", "POST", f"{A}/conversations/{RID}/messages", "", [], UNREADABLE, None),
 ("a turn: the id is bound before the Content-Type", "POST", f"{A}/conversations/nope/messages", '{"text":"hi"}', [], BAD("id", "nope"), "text/plain"),
 ("a turn: application/json with a charset", "POST", f"{A}/conversations/{RID}/messages", '{"text":"hi"}', [], DENIED, "application/json; charset=utf-8"),
 ("a turn: a JSON media type in capitals", "POST", f"{A}/conversations/{RID}/messages", '{"text":"hi"}', [], DENIED, "Application/JSON"),
 ("a turn: a +json media type", "POST", f"{A}/conversations/{RID}/messages", '{"text":"hi"}', [], DENIED, "application/vnd.acme+json"),
 ("a turn: JSON in another charset", "POST", f"{A}/conversations/{RID}/messages", '{"text":"hi"}', [], DENIED, "application/json; charset=ISO-8859-1"),
 ("a turn: a Content-Type without a slash", "POST", f"{A}/conversations/{RID}/messages", '{"text":"hi"}', [], {"status": 415, "code": "INVALID_REQUEST", "message": "Invalid mime type \"json\": does not contain '/'"}, "json"),
 ("a turn: an empty body sent as JSON", "POST", f"{A}/conversations/{RID}/messages", "", [], UNREADABLE, "application/json"),
 ("changing settings: a JSON body without a Content-Type", "PUT", f"{A}/organizations/{RID}/settings", "{}", ["egradx.assistant.use"], UNSUPPORTED("application/octet-stream"), None),
 ("setting a key: a JSON body sent as text/plain", "PUT", f"{A}/organizations/{RID}/keys/anthropic", '{"apiKey":"placeholder"}', [], UNSUPPORTED("text/plain;charset=UTF-8"), "text/plain"),
]
ocases = []
for name, method, path, body, authorities, expect, *content_type in order:
    case = {"name": name, "method": method, "path": path}
    if body is not None: case["body"] = body
    if content_type: case["contentType"] = content_type[0]
    case["authorities"] = authorities
    case.update(expect)
    ocases.append(case)
write("assistant-request-order.json", {
    "description": "The order the assistant's endpoints (contracts/openapi/assistant.yaml) check a request in, as Spring runs Java's EgradxAssistantController: first the request's values are bound, in the method's parameter order (path, then query, then the JSON body), so a malformed one is 400 INVALID_REQUEST whoever asks, signed in or not; only then the endpoint's guard (403 ACCESS_DENIED for a caller without the authority); then the method itself, whose own checks (such as monthlyBudget's type) come after the guard. Each case: the method and the path with its query, 'body' (absent: no body), 'contentType' (the Content-Type sent with the body; absent: application/json; null: none), 'authorities' (null: not signed in; else a person signed into an organization with these authorities), and the expected status and error code, with the message for a 400 (Spring's words, as egradx-core's exception handling answers them). A path or query UUID is read as Spring converts it (contracts/test-vectors/uuid-parse.json: trimmed, then java.util.UUID.fromString, which also takes forms such as 1-1-1-1-1; without text it is 'converted to null'); a JSON body is read only from application/json or application/*+json (any case, any parameters, any charset): a body sent without a Content-Type or as another type on POST, PUT or PATCH is 415 INVALID_REQUEST in Spring's words (as egradx-sdk's fallback advice answers it; a Content-Type that names no charset is reported with Spring Boot's request encoding, ';charset=UTF-8', added), at the point the body is bound, while no body and no Content-Type is no body; a date is ISO yyyy-mm-dd; an empty optional value is absent, an empty int with a default is the default, an empty required date is 'present but converted to null'.",
    "cases": ocases})
