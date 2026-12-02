package com.drivemate.api;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;

@org.springframework.scheduling.annotation.EnableScheduling
@SpringBootApplication
public class DriveMateApplication {
    public static void main(String[] args) {
        SpringApplication.run(DriveMateApplication.class, args);
    }
}
