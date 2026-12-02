package com.drivemate.api;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.Executors;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Future;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;

/** A single bounded, offline inference slot. Killing a failed frame also discards the stream. */
final class ResidentPriceWorker implements AutoCloseable {
    private final Semaphore slot = new Semaphore(1);
    private final ObjectMapper json;
    private final ExecutorService io = Executors.newSingleThreadExecutor(r -> {
        Thread thread = new Thread(r, "offline-price-inference");
        thread.setDaemon(true);
        return thread;
    });
    private Process process;
    private BufferedInputStream responses;
    private boolean closed;

    ResidentPriceWorker(ObjectMapper json) { this.json = json; }

    synchronized void prepare(List<String> command, JsonWorkerProcess.Starter starter) throws IOException {
        if (closed) throw new IOException("Closed");
        if (process == null || !process.isAlive()) {
            process = starter.start(command);
            responses = new BufferedInputStream(process.getInputStream());
        }
    }

    JsonWorkerProcess.Result run(List<String> command, JsonNode request, int timeout, JsonWorkerProcess.Starter starter) {
        if (!slot.tryAcquire()) throw new ApiException("prediction_busy", "다른 가격을 분석하고 있어요. 잠시 후 다시 시도해 주세요.", 429);
        Future<JsonWorkerProcess.Result> frame = null;
        try {
            final Process worker;
            final BufferedInputStream input;
            synchronized (this) {
                prepare(command, starter);
                worker = process;
                input = responses;
            }
            String id = UUID.randomUUID().toString();
            frame = io.submit(() -> {
                var output = worker.getOutputStream();
                output.write((id + "\t" + request + "\n").getBytes(StandardCharsets.UTF_8));
                output.flush();
                var bytes = new ByteArrayOutputStream();
                while (bytes.size() <= JsonWorkerProcess.MAX_OUTPUT_BYTES) {
                    int b = input.read();
                    if (b < 0) throw new IOException("Unexpected end of frame");
                    if (b == '\n') {
                        JsonNode result = json.readTree(bytes.toByteArray());
                        if (!id.equals(result.path("id").asText()) || !result.path("exit").isInt()
                                || !result.path("body").isObject()) throw new IOException("Invalid frame");
                        return new JsonWorkerProcess.Result(result.get("exit").intValue(), result.get("body"));
                    }
                    bytes.write(b);
                }
                throw new IOException("Oversized frame");
            });
            return frame.get(timeout, TimeUnit.SECONDS);
        } catch (TimeoutException e) {
            reset();
            throw new ApiException("prediction_timeout", "가격 분석 시간이 초과됐어요.", 504);
        } catch (Exception e) {
            reset();
            if (e instanceof InterruptedException) Thread.currentThread().interrupt();
            throw new ApiException("prediction_failed", "가격 분석을 완료하지 못했어요.", 502);
        } finally {
            if (frame != null) frame.cancel(true);
            slot.release();
        }
    }

    private synchronized void reset() {
        if (process != null) {
            process.destroyForcibly();
            process = null;
            responses = null;
        }
    }

    @Override public synchronized void close() {
        closed = true;
        reset();
        io.shutdownNow();
    }
}
