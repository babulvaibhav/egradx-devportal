package com.egradx.oim.dashboard.application;

import com.egradx.redis.EgradxRedisCacheEvictions;
import org.springframework.stereotype.Component;

import java.util.UUID;

/**
 * Evicts an organization's dashboard summary on every instance. Injected into the services that
 * change what the dashboard counts (products, warehouses, inventory, orders, customers) and called
 * after their change; a separate component so that they need know nothing else about the dashboard.
 * <p>
 * egradx-redis's {@link EgradxRedisCacheEvictions} evicts this instance's entry at once and again
 * once the caller's transaction commits (evicting only mid-transaction would leave a window where
 * a concurrent read caches the pre-change value again), then tells every other instance through
 * Redis to evict theirs. Each instance's cache is in process ({@code CacheConfig}): with Redis down
 * the eviction is this instance's only, and the others' entries expire within 60 seconds.
 */
// docs:region dashboard-evictor
@Component
public class DashboardCacheEvictor {

    private final EgradxRedisCacheEvictions evictions;

    public DashboardCacheEvictor(EgradxRedisCacheEvictions evictions) {
        this.evictions = evictions;
    }

    public void evict(UUID organizationId) {
        // The key DashboardService's @Cacheable writes: dashboard:{organizationId}:summary.
        evictions.evict("dashboard", "dashboard:" + organizationId + ":summary");
    }
}
// docs:end
