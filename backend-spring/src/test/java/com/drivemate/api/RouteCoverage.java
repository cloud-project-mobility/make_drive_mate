package com.drivemate.api;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.annotation.Configuration;
import org.springframework.web.servlet.HandlerInterceptor;
import org.springframework.web.servlet.HandlerMapping;
import org.springframework.web.servlet.config.annotation.InterceptorRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;

/** Opt-in HTTP coverage for the test classpath. Log only method, route template and status. */
@Configuration(proxyBeanMethods = false)
@ConditionalOnProperty(name = "drivemate.verify-routes", havingValue = "true")
class RouteCoverage implements WebMvcConfigurer {
    private static final Logger LOG = LoggerFactory.getLogger(RouteCoverage.class);
    private static final Set<String> observed = ConcurrentHashMap.newKeySet();

    @Override public void addInterceptors(InterceptorRegistry registry) {
        registry.addInterceptor(new HandlerInterceptor() {
            @Override public void afterCompletion(HttpServletRequest request, HttpServletResponse response,
                    Object handler, Exception exception) {
                Object pattern = request.getAttribute(HandlerMapping.BEST_MATCHING_PATTERN_ATTRIBUTE);
                if (pattern == null) return;
                String result = request.getMethod() + " " + pattern + " " + response.getStatus();
                if (observed.add(result)) LOG.info("Verified route {}", result);
            }
        }).addPathPatterns("/api/v1/**");
    }
}
