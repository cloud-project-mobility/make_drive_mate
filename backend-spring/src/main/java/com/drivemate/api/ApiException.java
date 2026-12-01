package com.drivemate.api;

public class ApiException extends RuntimeException {
    private final String code;
    private final int status;
    private final String scope;

    public ApiException(String code, String message, int status) {
        this(code, message, status, null);
    }

    ApiException(String code, String message, int status, String scope) {
        super(message);
        this.code = code;
        this.status = status;
        this.scope = scope;
    }

    public String code() { return code; }
    public int status() { return status; }
    public String scope() { return scope; }

    public static ApiException invalid() {
        return new ApiException("invalid_request", "입력 형식과 범위를 확인해 주세요.", 422);
    }
}
