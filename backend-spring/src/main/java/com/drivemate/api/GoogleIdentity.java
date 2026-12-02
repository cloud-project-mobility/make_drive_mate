package com.drivemate.api;

/** Profile obtained only after signature, issuer, audience, nonce and email validation. */
public record GoogleIdentity(String subject, String email, String name, String givenName,
                             String familyName, String picture) { }
