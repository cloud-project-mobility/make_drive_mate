package com.drivemate.api;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

@Service
public class AuctionEvidenceService implements AutoCloseable {
    private final JsonWorkerProcess runner;
    private final String python;
    private final String script;
    private final String database;
    private final String checksum;

    public AuctionEvidenceService(ObjectMapper json,
            @Value("${DRIVEMATE_PYTHON:python3}") String python,
            @Value("${DRIVEMATE_AUCTION_WORKER:../backend/scripts/auction_evidence.py}") String script,
            @Value("${DRIVEMATE_AUCTION_DB:}") String database,
            @Value("${DRIVEMATE_AUCTION_DB_SHA256:}") String checksum) {
        this.runner = new JsonWorkerProcess(json);
        this.python = python;
        this.script = script;
        this.database = database;
        this.checksum = checksum;
    }

    static void validate(JsonNode request) {
        ValuationService.validate(request);
        if (!request.path("vehicle").has("model_year") || request.has("use_llm")
                || request.has("holding_criteria")) throw ApiException.invalid();
    }

    public JsonNode query(JsonNode request) {
        validate(request);
        if (database.isBlank()) throw new ApiException("auction_unavailable", "실제 낙찰 자료가 아직 연결되지 않았어요.", 503);
        List<String> command = new ArrayList<>(List.of(python, script, "query", "--database", database));
        if (!checksum.isBlank()) command.addAll(List.of("--sha256", checksum));
        JsonWorkerProcess.Result output = runner.run(command, request, 30, this::start, "auction_evidence");
        JsonNode response = output.body();
        if (output.exitCode() != 0 || !response.path("ok").asBoolean(false)
                || !"auction-evidence-v1".equals(response.path("evidence").path("schema_version").asText()))
            throw new ApiException("auction_unavailable", "실제 낙찰 자료를 확인하지 못했어요. 잠시 후 다시 시도해 주세요.", 503);
        return response;
    }

    Process start(List<String> command) throws IOException {
        ProcessBuilder builder = new ProcessBuilder(command).redirectError(ProcessBuilder.Redirect.DISCARD);
        builder.environment().keySet().retainAll(Set.of("PATH", "HOME", "LANG", "LC_ALL", "SYSTEMROOT", "TMPDIR", "TMP", "TEMP"));
        builder.environment().put("PYTHONUTF8", "1");
        return builder.start();
    }

    @jakarta.annotation.PreDestroy @Override public void close() { runner.close(); }
}
