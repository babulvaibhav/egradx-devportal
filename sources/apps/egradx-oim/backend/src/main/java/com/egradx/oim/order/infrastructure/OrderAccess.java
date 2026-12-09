package com.egradx.oim.order.infrastructure;

import java.util.Optional;
import java.util.UUID;

import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

import com.egradx.auth.access.EgradxAccessPolicy;
import com.egradx.auth.access.EgradxAccessRules;
import com.egradx.oim.common.tenant.CurrentTenant;
import com.egradx.oim.order.domain.Order;

/**
 * Who may do what to an order (docs/auth/access-control.md), by the SDK's owner rule: {@code order.cancel} cancels your
 * own orders, {@code order.cancel.any} anyone's. An id that is not an order of the caller's organization has no owner,
 * so it is refused.
 */
@Configuration
public class OrderAccess {

    @Bean
    EgradxAccessPolicy orderAccessPolicy(OrderRepository orders, CurrentTenant tenant) {
        return EgradxAccessRules.owner("order", id -> parse(id)
            .flatMap(orderId -> orders.findByIdAndOrganizationId(orderId, tenant.organizationId()))
            .map(Order::getCreatedBy));
    }

    private static Optional<UUID> parse(String id) {
        try {
            return Optional.of(UUID.fromString(id));
        } catch (IllegalArgumentException | NullPointerException e) {
            return Optional.empty();
        }
    }
}
