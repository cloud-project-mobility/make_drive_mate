package com.drivemate.api;

import com.fasterxml.jackson.databind.JsonNode;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.function.Supplier;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/** A bounded consumer group in one API task. Never caches a completed result or a transcript. */
final class AnalysisGroup implements AutoCloseable {
    private record Key(String account, JsonNode request) {}
    private static final Logger log = LoggerFactory.getLogger(AnalysisGroup.class);
    private static final int MAX_CALLERS = 4;
    private static final class Flight {
        final CompletableFuture<JsonNode> result = new CompletableFuture<>();
        int joined;
    }
    private final Map<Key, Flight> pending = new HashMap<>();
    private final ThreadPoolExecutor workers;
    private final String name;
    private final int slots;
    private int callers;

    AnalysisGroup(String name, int slots) {
        this.name = name;
        this.slots = slots;
        workers = new ThreadPoolExecutor(slots, slots, 0, TimeUnit.SECONDS, new ArrayBlockingQueue<>(slots), task -> {
            var thread = new Thread(task, "drivemate-" + name);
            thread.setDaemon(true);
            return thread;
        });
        workers.prestartAllCoreThreads();
    }

    JsonNode run(String account, JsonNode request, Supplier<JsonNode> action) {
        Key key = new Key(account, request);
        Flight flight;
        synchronized (this) {
            flight = pending.get(key);
            if (workers.isShutdown() || callers >= MAX_CALLERS || (flight == null && pending.size() >= slots))
                throw new ApiException(name + "_busy", "다른 요청을 처리하고 있어요. 잠시 후 다시 시도해 주세요.", 429);
            if (flight == null) {
                var leader = new Flight();
                pending.put(key, leader);
                workers.execute(() -> execute(key, leader, action));
                flight = leader;
            } else flight.joined++;
            callers++;
        }
        try {
            return flight.result.get();
        } catch (InterruptedException error) {
            Thread.currentThread().interrupt();
            throw new ApiException(name + "_interrupted", "요청이 중단됐어요.", 503);
        } catch (ExecutionException error) {
            if (error.getCause() instanceof RuntimeException cause) throw cause;
            if (error.getCause() instanceof Error cause) throw cause;
            throw new IllegalStateException(error.getCause());
        } finally { synchronized (this) { callers--; } }
    }

    private void execute(Key key, Flight flight, Supplier<JsonNode> action) {
        long start = System.nanoTime();
        JsonNode value = null;
        Throwable failure = null;
        try { value = action.get(); }
        catch (Throwable cause) { failure = cause; }
        int joined;
        synchronized (this) {
            pending.remove(key);
            joined = flight.joined;
            if (failure == null) flight.result.complete(value);
            else flight.result.completeExceptionally(failure);
        }
        log.info("analysis group={} joined={} duration_ms={} outcome={}", name, joined,
                TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - start), failure == null ? "ok" : "error");
    }
    @Override public synchronized void close() { workers.shutdown(); }
}
