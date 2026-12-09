package com.egradx.oim.common.config;

import com.github.benmanes.caffeine.cache.Caffeine;
import org.springframework.boot.cache.autoconfigure.CacheManagerCustomizer;
import org.springframework.cache.caffeine.CaffeineCacheManager;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

import java.time.Duration;

/**
 * OIM's caches, in process in every profile: Redis only tells the other instances what changed
 * ({@code DashboardCacheEvictor}), so a request never waits on Redis, and an instance serves on
 * while Redis is down.
 *
 * <p>The dashboard cache is added to the SDK's own cache manager (egradx-auth's Caffeine, which
 * holds the per-request {@code egradx-role-authorities} cache) through a
 * {@link CacheManagerCustomizer}, not by declaring a {@code CacheManager}: one declared here would
 * displace the SDK's, and with it the role-authorities cache and its TTL
 * ({@code egradx.auth.role-authorities-cache-ttl-seconds}). The SDK's manager serves only the names
 * registered on it, so a {@code @Cacheable} name missing here fails with "Cannot find cache".</p>
 */
@Configuration
public class CacheConfig {

    /** The dashboard summary, per organization, for 60 seconds at most. */
    public static final Duration DASHBOARD_TTL = Duration.ofSeconds(60);

    // docs:region dashboard-cache-config
    @Bean
    public CacheManagerCustomizer<CaffeineCacheManager> dashboardCache() {
        return manager -> manager.registerCustomCache("dashboard",
                Caffeine.newBuilder().expireAfterWrite(DASHBOARD_TTL).build());
    }
    // docs:end
}
