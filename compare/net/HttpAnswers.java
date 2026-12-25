package dev.jharness.net.http;

import com.fasterxml.jackson.databind.JsonNode;

/** The original's answers about package http; null for a question of another kind. */
public final class HttpAnswers {
    public static String answer(JsonNode q) throws Exception {
        return switch (q.get("kind").asText()) {
            default -> null;
        };
    }
}
