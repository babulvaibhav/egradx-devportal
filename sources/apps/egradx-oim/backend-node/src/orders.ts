import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { assistantTool } from '@babulvaibhav/egradx-assistant/express';
import { requireAccess, requireAuthority } from '@babulvaibhav/egradx-sdk/express';
import { currentTransaction, egradxTransaction, isUuid, ownerRule, type EgradxAccessPolicy } from '@babulvaibhav/egradx-sdk';
import { Prisma, type Order, type OrderItem, type PrismaClient } from './generated/prisma/client.js';
import {
  accessDenied,
  bind,
  bindObject,
  caller,
  checkedInHandler,
  conflict,
  insufficientInventory,
  invalidRequest,
  invalidTransition,
  money,
  notFound,
  orderBy,
  page,
  pageable,
  plain,
  queryParam,
  route,
  rules,
  uuidParam,
  uuidFirst,
  OimError,
  unreadableBody,
} from './http.js';
import { compareJavaUuids, type InventoryOperations } from './inventory.js';
import { AuditActions, Permissions, audit, organizationOf, type Oim } from './oim.js';
import { localDateTime, localNow } from './time.js';

const STATUSES = 'PENDING|CONFIRMED|PROCESSING|COMPLETED|CANCELLED';
const PROPERTIES = ['id', 'organizationId', 'customerId', 'status', 'totalAmount', 'notes', 'createdAt', 'updatedAt'];

type OrderWithItems = Order & { items: OrderItem[] };

/** As Java's OrderResponse and OrderItemResponse. */
export const orderResponse = (o: OrderWithItems) => ({
  id: o.id, customerId: o.customerId, status: o.status, totalAmount: money(o.totalAmount), notes: o.notes,
  createdAt: localDateTime(o.createdAt), updatedAt: localDateTime(o.updatedAt),
  items: o.items.map((i) => ({ id: i.id, productId: i.productId, quantity: i.quantity, unitPrice: money(i.unitPrice), totalPrice: money(i.totalPrice),
    warehouseId: i.warehouseId })),
  createdBy: o.createdBy,
});

/**
 * Who may do what to an order (docs/auth/access-control.md), by the SDK's owner rule: order.cancel cancels your own
 * orders, order.cancel.any anyone's. An id that is not an order of the caller's organization has no owner, so it is
 * refused. As Java's OrderAccess.
 */
export function orderAccessPolicy(prisma: PrismaClient): EgradxAccessPolicy {
  return ownerRule('order', async (id, request) => {
    if (!id || !isUuid(id)) {
      return undefined;
    }
    // In the request's transaction, if there is one.
    const reader = currentTransaction()?.tx ?? prisma;
    const [row] = await reader.$queryRawUnsafe<{ created_by: string | null }[]>(
      'SELECT created_by::text AS created_by FROM orders WHERE id = $1::uuid AND organization_id = $2::uuid', id, request.organizationId);
    return row?.created_by;
  });
}

/** The only moves an order may make. */
function validTransition(current: string, next: string): boolean {
  switch (current) {
    case 'PENDING': return next === 'CONFIRMED' || next === 'CANCELLED';
    case 'CONFIRMED': return next === 'PROCESSING' || next === 'CANCELLED';
    case 'PROCESSING': return next === 'COMPLETED';
    default: return false;
  }
}

const itemFields = {
  productId: { kind: 'uuid' as const, rules: [rules.notNull('Product ID is required')] },
  quantity: { kind: 'integer' as const, rules: [rules.notNull('Quantity is required'), rules.positive('Quantity must be positive')] },
  warehouseId: { kind: 'uuid' as const, rules: [rules.notNull('Warehouse ID is required')] },
};

/** /v1/orders, as Java's OrderController and OrderService. */
export function orderRoutes(oim: Oim, inventory: InventoryOperations): Router {
  const router = Router();
  const { prisma, auditor, dashboard } = oim;
  const inTx = <R>(fn: (tx: Prisma.TransactionClient) => Promise<R>) => egradxTransaction(prisma, (raw) => fn(raw as unknown as Prisma.TransactionClient));

  router.post('/v1/orders', route(async (request, response) => {
    caller();
    const body = bind(request, {
      customerId: { kind: 'uuid', rules: [rules.notNull('Customer ID is required')] },
      items: { kind: 'array', rules: [rules.notEmpty('Order items are required')] },
      notes: { kind: 'string', rules: [rules.maxLength(1000, 'Notes must not exceed 1000 characters')] },
    });
    // @Valid on the items: each is bound and checked as its own record.
    const items = (body.items as unknown[]).map((raw) => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw unreadableBody();
      }
      return bindObject(raw as Record<string, unknown>, itemFields) as { productId: string; quantity: number; warehouseId: string };
    });
    const messages = items.flatMap((item) => Object.entries(itemFields).flatMap(([name, field]) => field.rules
      .map((rule) => rule(item[name as keyof typeof item])).filter((m): m is string => !!m)));
    if (messages.length) {
      throw invalidRequest(messages.join(', '));
    }
    const me = caller(Permissions.ORDER_CREATE);
    const organizationId = organizationOf(me);
    response.json(await inTx(async (tx) => {
      const customer = await tx.customer.findFirst({ where: { id: body.customerId as string, organizationId } });
      if (!customer) {
        throw notFound('Customer not found');
      }
      const products = new Map<string, { name: string; price: Prisma.Decimal; status: string }>();
      for (const productId of new Set(items.map((item) => item.productId))) {
        const product = await tx.product.findFirst({ where: { id: productId, organizationId } });
        if (!product) {
          throw notFound(`Product not found: ${productId}`);
        }
        products.set(productId, product);
      }
      const disabled = [...products.values()].find((product) => product.status === 'DISABLED');
      if (disabled) {
        throw conflict(`Product "${disabled.name}" is disabled and cannot be ordered`);
      }
      const lines: { inventoryId: string; item: (typeof items)[number] }[] = [];
      for (const item of items) {
        const stock = await tx.inventory.findFirst({ where: { organizationId, warehouseId: item.warehouseId, productId: item.productId } });
        if (!stock) {
          throw notFound('Inventory not found for warehouse and product');
        }
        lines.push({ inventoryId: stock.id, item });
      }
      // Reserved in one order (Java's UUID order), so concurrent orders can't deadlock.
      lines.sort((a, b) => compareJavaUuids(a.inventoryId, b.inventoryId));
      let total = new Prisma.Decimal(0);
      const orderItems: Omit<OrderItem, 'orderId'>[] = [];
      for (const { inventoryId, item } of lines) {
        try {
          await inventory.reserve(tx, organizationId, inventoryId, item.quantity);
        } catch (error) {
          if (error instanceof OimError && error.code === 'INSUFFICIENT_INVENTORY') {
            throw insufficientInventory(`INSUFFICIENT_INVENTORY for product: ${item.productId}`);
          }
          throw error;
        }
        const unitPrice = products.get(item.productId)!.price;
        const totalPrice = unitPrice.mul(item.quantity);
        orderItems.push({ id: randomUUID(), productId: item.productId, quantity: item.quantity, unitPrice, totalPrice, warehouseId: item.warehouseId });
        total = total.add(totalPrice);
      }
      const now = localNow();
      const saved = await tx.order.create({
        data: { id: randomUUID(), organizationId, customerId: customer.id, status: 'PENDING', totalAmount: total, notes: body.notes as string | null,
          createdAt: now, updatedAt: now, createdBy: me.userId || null, items: { create: orderItems } },
        include: { items: true },
      });
      // In reservation order, as the Java backend returns the order it just made.
      saved.items.sort((a, b) => orderItems.findIndex((i) => i.id === a.id) - orderItems.findIndex((i) => i.id === b.id));
      const result = orderResponse(saved);
      await auditor.record(audit(AuditActions.ORDER_CREATED).organization(organizationId).entity('order', saved.id).after(plain(result)).build());
      await inventory.notifications.orderCreated(organizationId, { id: saved.id, customerId: saved.customerId, status: saved.status,
        totalAmount: saved.totalAmount.toFixed(2), itemCount: saved.items.length });
      dashboard.evict(organizationId);
      return result;
    }));
  }));

  router.get('/v1/orders/:id', checkedInHandler(requireAuthority(Permissions.ORDER_READ)),
    assistantTool({ name: 'get_order', summary: 'Get one order: its customer, status, total and items', freeText: ['notes'] }), route(async (request, response) => {
    caller();
    const id = uuidParam(request, 'id');
    const organizationId = organizationOf(caller(Permissions.ORDER_READ));
    const order = await prisma.order.findFirst({ where: { id, organizationId }, include: { items: true } });
    if (!order) {
      throw notFound('Order not found');
    }
    response.json(orderResponse(order));
  }));

  router.get('/v1/orders', checkedInHandler(requireAuthority(Permissions.ORDER_READ)),
    assistantTool({ name: 'search_orders', summary: "Search orders, by a customer's name or email, or by status", freeText: ['notes'] }), route(async (request, response) => {
    caller();
    const search = typeof request.query.search === 'string' ? request.query.search : null;
    const status = queryParam(request, 'status', `enum:${STATUSES}`);
    const paging = pageable(request);
    const organizationId = organizationOf(caller(Permissions.ORDER_READ));
    let where: Prisma.OrderWhereInput = { organizationId };
    if (search) {
      // As Java's query: orders whose customer's name or email contains the text.
      const customers = await prisma.customer.findMany({ select: { id: true },
        where: { OR: [{ name: { contains: search, mode: 'insensitive' } }, { email: { contains: search, mode: 'insensitive' } }] } });
      where = { organizationId, customerId: { in: customers.map((c) => c.id) } };
    } else if (status) {
      where = { organizationId, status };
    }
    const [rows, total] = await Promise.all([
      prisma.order.findMany({ where, include: { items: true }, orderBy: orderBy(paging, 'Order', PROPERTIES), skip: paging.page * paging.size, take: paging.size }),
      prisma.order.count({ where }),
    ]);
    response.json(page(rows.map(orderResponse), total, paging));
  }));

  router.patch('/v1/orders/:id/status', route(async (request, response) => {
    caller();
    const id = uuidParam(request, 'id');
    const body = bind(request, { status: { kind: `enum:${STATUSES}`, rules: [rules.notNull('Status is required')] } });
    const me = caller(Permissions.ORDER_CREATE, Permissions.ORDER_CANCEL, Permissions.ORDER_CANCEL_ANY);
    response.json(await changeStatus(id, me, body.status as string));
  }));

  /**
   * Cancels an order, as Java's OrderController.cancelOrder: the record rule (order.cancel for your own orders,
   * order.cancel.any for anyone's) is the route's guard, so the assistant reads it; then the same change as /status to
   * CANCELLED. The assistant's cancel_order tool.
   */
  router.patch('/v1/orders/:id/cancel', uuidFirst('id'), requireAccess('order', 'id', 'cancel'),
    assistantTool({ name: 'cancel_order', mode: 'confirm', summary: 'Cancel an order', destructive: true }), route(async (request, response) => {
      const id = uuidParam(request, 'id');
      response.json(await changeStatus(id, caller(), 'CANCELLED'));
    }));

  async function changeStatus(id: string, me: ReturnType<typeof caller>, next: string) {
    const organizationId = organizationOf(me);
    return inTx(async (tx) => {
      const order = await tx.order.findFirst({ where: { id, organizationId }, include: { items: true } });
      if (!order) {
        throw notFound('Order not found');
      }
      const current = order.status;
      if (!validTransition(current, next)) {
        throw invalidTransition(`Invalid status transition from ${current} to ${next}`);
      }
      // Cancelling follows the owner rule (orderAccessPolicy): order.cancel for your own orders, order.cancel.any for anyone's.
      // Every other forward transition only needs order.create (which Staff also hold).
      if (next === 'CANCELLED') {
        if (!(await oim.auth.access.can('order', id, 'cancel'))) {
          throw accessDenied(me.authorities.has(Permissions.ORDER_CANCEL) ? 'You can cancel only your own orders'
            : `Missing permission: ${Permissions.ORDER_CANCEL}`);
        }
      } else if (!me.authorities.has(Permissions.ORDER_CREATE)) {
        throw accessDenied(`Missing permission: ${Permissions.ORDER_CREATE}`);
      }
      const before = orderResponse(order);
      // docs:region order-status-cas
      // A bulk update, as Java's: the status only if it is still what was read, and updated_at untouched.
      const updated = await tx.$executeRawUnsafe(`UPDATE orders SET status = $4 WHERE id = $1::uuid AND organization_id = $2::uuid AND status = $3`,
        id, organizationId, current, next);
      if (updated === 0) {
        throw invalidTransition(`Order status changed concurrently — expected ${current}, please retry`);
      }
      // docs:end
      for (const item of order.items) {
        if (item.warehouseId === null) {
          continue;
        }
        const stock = await tx.inventory.findFirst({ where: { organizationId, warehouseId: item.warehouseId, productId: item.productId } });
        if (stock && next === 'CANCELLED') {
          await inventory.release(tx, organizationId, stock.id, item.quantity);
        } else if (stock && next === 'COMPLETED') {
          await inventory.consumeReserved(tx, organizationId, stock.id, item.quantity);
        }
      }
      const saved = (await tx.order.findFirst({ where: { id, organizationId }, include: { items: true } }))!;
      const result = orderResponse(saved);
      await auditor.record(audit(AuditActions.ORDER_STATUS_CHANGED).organization(organizationId).entity('order', saved.id)
        .before(plain(before)).after(plain(result)).detail('from', current).detail('to', next).build());
      if (next === 'CANCELLED') {
        await inventory.notifications.orderCancelled(organizationId, { id: saved.id, customerId: saved.customerId, totalAmount: saved.totalAmount.toFixed(2) });
      }
      dashboard.evict(organizationId);
      return result;
    });
  }

  return router;
}
