package com.drivemate.api;

import org.springframework.context.annotation.Configuration;
import org.springframework.web.servlet.config.annotation.CorsRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;

@Configuration
public class WebConfiguration implements WebMvcConfigurer {
    private final AppSettings settings;

    public WebConfiguration(AppSettings settings) { this.settings = settings; }

    @Override
    public void addCorsMappings(CorsRegistry registry) {
        registry.addMapping("/api/v1/auth/session/**").allowedOrigins(settings.corsOrigins().toArray(String[]::new))
                .allowedMethods("POST", "OPTIONS").allowedHeaders("Authorization", "Content-Type").allowCredentials(true);
        registry.addMapping("/api/v1/auth/google/**").allowedOrigins(settings.corsOrigins().toArray(String[]::new))
                .allowedMethods("GET", "POST", "OPTIONS").allowedHeaders("Authorization", "Content-Type").allowCredentials(true);
        registry.addMapping("/api/**").allowedOrigins(settings.corsOrigins().toArray(String[]::new))
                .allowedMethods("GET", "POST", "PUT", "DELETE", "OPTIONS")
                .allowedHeaders("Authorization", "Content-Type").allowCredentials(false);
    }
}
