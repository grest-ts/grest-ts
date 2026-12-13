<!-- THIS FILE IS GENERATED - DO NOT EDIT -->

# Package Dependencies

> 🟢 Node.js &nbsp; 🌐 Browser

```mermaid
flowchart TB
    subgraph L0[" "]
        api-docs["api-docs 🟢"]
        asyncapi["asyncapi 🟢"]
        channels-redis["channels-redis 🟢"]
        cli["cli "]
        config-aws["config-aws 🟢"]
        create-starter["create-starter "]
        discovery-kubernetes["discovery-kubernetes 🟢"]
        discovery-migration["discovery-migration 🟢"]
        discovery-static["discovery-static 🟢"]
        events-aws["events-aws 🟢"]
        events-azure["events-azure 🟢"]
        events-gcp["events-gcp 🟢"]
        http-file["http-file 🟢🌐"]
        intl["intl 🟢🌐"]
        lock-dynamodb["lock-dynamodb 🟢"]
        plugins["plugins 🟢"]
        schema-benchmark["schema-benchmark 🟢"]
        service-auth-aws["service-auth-aws 🟢🌐"]
        sql["sql 🟢"]
        struct["struct 🟢"]
        testkit-vitest["testkit-vitest 🟢"]
        trace-http["trace-http 🟢"]
    end
    subgraph L1[" "]
        channels["channels 🟢🌐"]
        db-mysql["db-mysql 🟢"]
        db-postgre["db-postgre 🟢"]
        events["events 🟢"]
        job["job 🟢"]
        mcp["mcp 🟢🌐"]
        oauth["oauth 🟢🌐"]
        testkit["testkit 🟢"]
    end
    subgraph L2[" "]
        auth["auth 🟢🌐"]
        db-dynamodb["db-dynamodb 🟢"]
        lock["lock 🟢"]
        openapi["openapi 🟢🌐"]
        runtime["runtime 🟢"]
        service-auth["service-auth 🟢🌐"]
        testkit-runtime["testkit-runtime 🟢"]
        websocket["websocket 🟢🌐"]
    end
    subgraph L3[" "]
        config["config 🟢"]
        discovery-local["discovery-local 🟢"]
        http["http 🟢🌐"]
    end
    subgraph L4[" "]
        discovery["discovery 🟢"]
        ipc["ipc 🟢"]
        logger-console["logger-console 🟢"]
        metrics["metrics 🟢"]
    end
    subgraph L5[" "]
        logger["logger 🟢🌐"]
        schema-file["schema-file 🟢🌐"]
        trace["trace 🟢🌐"]
    end
    subgraph L6[" "]
        context["context 🟢🌐"]
        locator["locator 🟢"]
    end
    subgraph L7[" "]
        common["common 🟢🌐"]
        schema["schema 🟢🌐"]
    end
    api-docs --> context
    api-docs --> http
    api-docs --> locator
    api-docs --> schema
    api-docs --> websocket
    asyncapi --> http
    asyncapi --> locator
    asyncapi --> openapi
    asyncapi --> schema
    asyncapi --> websocket
    auth --> http
    auth --> schema
    channels --> common
    channels --> context
    channels --> http
    channels --> locator
    channels --> logger
    channels --> metrics
    channels --> schema
    channels --> websocket
    channels-redis --> channels
    channels-redis --> common
    channels-redis --> config
    channels-redis --> locator
    channels-redis --> logger
    channels-redis --> schema
    config --> common
    config --> locator
    config --> logger
    config --> schema
    config-aws --> config
    context --> common
    context --> schema
    db-dynamodb --> config
    db-dynamodb --> locator
    db-dynamodb --> logger
    db-dynamodb --> schema
    db-mysql --> config
    db-mysql --> locator
    db-mysql --> logger
    db-mysql --> schema
    db-postgre --> config
    db-postgre --> locator
    db-postgre --> logger
    db-postgre --> schema
    discovery --> locator
    discovery-kubernetes --> discovery
    discovery-kubernetes --> logger
    discovery-local --> common
    discovery-local --> discovery
    discovery-local --> ipc
    discovery-local --> locator
    discovery-local --> logger
    discovery-local --> logger-console
    discovery-local --> schema
    discovery-migration --> discovery
    discovery-migration --> logger
    discovery-static --> discovery
    discovery-static --> logger
    events --> common
    events --> config
    events --> context
    events --> discovery
    events --> locator
    events --> logger
    events --> metrics
    events --> schema
    events --> trace
    events-aws --> config
    events-aws --> events
    events-aws --> logger
    events-aws --> schema
    events-azure --> config
    events-azure --> events
    events-azure --> logger
    events-azure --> schema
    events-gcp --> config
    events-gcp --> events
    events-gcp --> logger
    events-gcp --> schema
    http --> common
    http --> context
    http --> discovery
    http --> locator
    http --> logger
    http --> metrics
    http --> schema
    http --> trace
    http-file --> common
    http-file --> context
    http-file --> http
    http-file --> schema
    intl --> context
    intl --> locator
    intl --> schema
    ipc --> common
    ipc --> locator
    ipc --> logger
    ipc --> schema
    ipc --> trace
    job --> config
    job --> context
    job --> locator
    job --> lock
    job --> logger
    job --> metrics
    job --> schema
    job --> trace
    locator --> common
    lock --> locator
    lock --> logger
    lock-dynamodb --> db-dynamodb
    lock-dynamodb --> lock
    lock-dynamodb --> schema
    logger --> common
    logger --> locator
    logger-console --> logger
    logger-console --> schema
    logger-console --> schema-file
    mcp --> context
    mcp --> http
    mcp --> locator
    mcp --> logger
    mcp --> metrics
    mcp --> openapi
    mcp --> schema
    metrics --> common
    metrics --> locator
    oauth --> auth
    oauth --> context
    oauth --> db-dynamodb
    oauth --> discovery
    oauth --> http
    oauth --> logger
    oauth --> schema
    oauth --> service-auth
    openapi --> context
    openapi --> http
    openapi --> locator
    openapi --> schema
    runtime --> common
    runtime --> context
    runtime --> discovery
    runtime --> discovery-local
    runtime --> locator
    runtime --> logger
    runtime --> metrics
    runtime --> trace
    schema-benchmark --> common
    schema-benchmark --> schema
    schema-file --> schema
    service-auth --> config
    service-auth --> context
    service-auth --> http
    service-auth --> logger
    service-auth --> schema
    service-auth-aws --> config
    service-auth-aws --> context
    service-auth-aws --> http
    service-auth-aws --> logger
    service-auth-aws --> schema
    sql --> common
    sql --> schema
    testkit --> common
    testkit --> context
    testkit --> ipc
    testkit --> locator
    testkit --> logger
    testkit --> logger-console
    testkit --> runtime
    testkit --> schema
    testkit --> testkit-runtime
    testkit --> trace
    testkit-runtime --> locator
    testkit-vitest --> channels
    testkit-vitest --> common
    testkit-vitest --> config
    testkit-vitest --> db-dynamodb
    testkit-vitest --> db-mysql
    testkit-vitest --> db-postgre
    testkit-vitest --> discovery
    testkit-vitest --> discovery-local
    testkit-vitest --> http
    testkit-vitest --> ipc
    testkit-vitest --> job
    testkit-vitest --> locator
    testkit-vitest --> logger
    testkit-vitest --> logger-console
    testkit-vitest --> mcp
    testkit-vitest --> metrics
    testkit-vitest --> oauth
    testkit-vitest --> schema-file
    testkit-vitest --> testkit
    testkit-vitest --> websocket
    trace --> context
    trace --> schema
    trace-http --> context
    trace-http --> schema
    trace-http --> trace
    websocket --> common
    websocket --> context
    websocket --> discovery
    websocket --> http
    websocket --> locator
    websocket --> logger
    websocket --> metrics
    websocket --> schema
    websocket --> trace
    style api-docs fill:#4E79A7,stroke:#4E79A7,color:#fff
    style asyncapi fill:#F28E2B,stroke:#F28E2B,color:#fff
    style auth fill:#E15759,stroke:#E15759,color:#fff
    style channels fill:#76B7B2,stroke:#76B7B2,color:#fff
    style channels-redis fill:#59A14F,stroke:#59A14F,color:#fff
    style cli fill:#EDC948,stroke:#EDC948,color:#fff
    style common fill:#B07AA1,stroke:#B07AA1,color:#fff
    style config fill:#FF9DA7,stroke:#FF9DA7,color:#fff
    style config-aws fill:#9C755F,stroke:#9C755F,color:#fff
    style context fill:#BAB0AC,stroke:#BAB0AC,color:#fff
    style create-starter fill:#86BCB6,stroke:#86BCB6,color:#fff
    style db-dynamodb fill:#8CD17D,stroke:#8CD17D,color:#fff
    style db-mysql fill:#B6992D,stroke:#B6992D,color:#fff
    style db-postgre fill:#499894,stroke:#499894,color:#fff
    style discovery fill:#D37295,stroke:#D37295,color:#fff
    style discovery-kubernetes fill:#A0CBE8,stroke:#A0CBE8,color:#fff
    style discovery-local fill:#FFBE7D,stroke:#FFBE7D,color:#fff
    style discovery-migration fill:#D4A6C8,stroke:#D4A6C8,color:#fff
    style discovery-static fill:#4E79A7,stroke:#4E79A7,color:#fff
    style events fill:#F28E2B,stroke:#F28E2B,color:#fff
    style events-aws fill:#E15759,stroke:#E15759,color:#fff
    style events-azure fill:#76B7B2,stroke:#76B7B2,color:#fff
    style events-gcp fill:#59A14F,stroke:#59A14F,color:#fff
    style http fill:#EDC948,stroke:#EDC948,color:#fff
    style http-file fill:#B07AA1,stroke:#B07AA1,color:#fff
    style intl fill:#FF9DA7,stroke:#FF9DA7,color:#fff
    style ipc fill:#9C755F,stroke:#9C755F,color:#fff
    style job fill:#BAB0AC,stroke:#BAB0AC,color:#fff
    style locator fill:#86BCB6,stroke:#86BCB6,color:#fff
    style lock fill:#8CD17D,stroke:#8CD17D,color:#fff
    style lock-dynamodb fill:#B6992D,stroke:#B6992D,color:#fff
    style logger fill:#499894,stroke:#499894,color:#fff
    style logger-console fill:#D37295,stroke:#D37295,color:#fff
    style mcp fill:#A0CBE8,stroke:#A0CBE8,color:#fff
    style metrics fill:#FFBE7D,stroke:#FFBE7D,color:#fff
    style oauth fill:#D4A6C8,stroke:#D4A6C8,color:#fff
    style openapi fill:#4E79A7,stroke:#4E79A7,color:#fff
    style plugins fill:#F28E2B,stroke:#F28E2B,color:#fff
    style runtime fill:#E15759,stroke:#E15759,color:#fff
    style schema fill:#76B7B2,stroke:#76B7B2,color:#fff
    style schema-benchmark fill:#59A14F,stroke:#59A14F,color:#fff
    style schema-file fill:#EDC948,stroke:#EDC948,color:#fff
    style service-auth fill:#B07AA1,stroke:#B07AA1,color:#fff
    style service-auth-aws fill:#FF9DA7,stroke:#FF9DA7,color:#fff
    style sql fill:#9C755F,stroke:#9C755F,color:#fff
    style struct fill:#BAB0AC,stroke:#BAB0AC,color:#fff
    style testkit fill:#86BCB6,stroke:#86BCB6,color:#fff
    style testkit-runtime fill:#8CD17D,stroke:#8CD17D,color:#fff
    style testkit-vitest fill:#B6992D,stroke:#B6992D,color:#fff
    style trace fill:#499894,stroke:#499894,color:#fff
    style trace-http fill:#D37295,stroke:#D37295,color:#fff
    style websocket fill:#A0CBE8,stroke:#A0CBE8,color:#fff
    linkStyle 0 stroke:#4E79A7,stroke-width:2px
    linkStyle 1 stroke:#4E79A7,stroke-width:2px
    linkStyle 2 stroke:#4E79A7,stroke-width:2px
    linkStyle 3 stroke:#4E79A7,stroke-width:2px
    linkStyle 4 stroke:#4E79A7,stroke-width:2px
    linkStyle 5 stroke:#F28E2B,stroke-width:2px
    linkStyle 6 stroke:#F28E2B,stroke-width:2px
    linkStyle 7 stroke:#F28E2B,stroke-width:2px
    linkStyle 8 stroke:#F28E2B,stroke-width:2px
    linkStyle 9 stroke:#F28E2B,stroke-width:2px
    linkStyle 10 stroke:#E15759,stroke-width:2px
    linkStyle 11 stroke:#E15759,stroke-width:2px
    linkStyle 12 stroke:#76B7B2,stroke-width:2px
    linkStyle 13 stroke:#76B7B2,stroke-width:2px
    linkStyle 14 stroke:#76B7B2,stroke-width:2px
    linkStyle 15 stroke:#76B7B2,stroke-width:2px
    linkStyle 16 stroke:#76B7B2,stroke-width:2px
    linkStyle 17 stroke:#76B7B2,stroke-width:2px
    linkStyle 18 stroke:#76B7B2,stroke-width:2px
    linkStyle 19 stroke:#76B7B2,stroke-width:2px
    linkStyle 20 stroke:#59A14F,stroke-width:2px
    linkStyle 21 stroke:#59A14F,stroke-width:2px
    linkStyle 22 stroke:#59A14F,stroke-width:2px
    linkStyle 23 stroke:#59A14F,stroke-width:2px
    linkStyle 24 stroke:#59A14F,stroke-width:2px
    linkStyle 25 stroke:#59A14F,stroke-width:2px
    linkStyle 26 stroke:#FF9DA7,stroke-width:2px
    linkStyle 27 stroke:#FF9DA7,stroke-width:2px
    linkStyle 28 stroke:#FF9DA7,stroke-width:2px
    linkStyle 29 stroke:#FF9DA7,stroke-width:2px
    linkStyle 30 stroke:#9C755F,stroke-width:2px
    linkStyle 31 stroke:#BAB0AC,stroke-width:2px
    linkStyle 32 stroke:#BAB0AC,stroke-width:2px
    linkStyle 33 stroke:#8CD17D,stroke-width:2px
    linkStyle 34 stroke:#8CD17D,stroke-width:2px
    linkStyle 35 stroke:#8CD17D,stroke-width:2px
    linkStyle 36 stroke:#8CD17D,stroke-width:2px
    linkStyle 37 stroke:#B6992D,stroke-width:2px
    linkStyle 38 stroke:#B6992D,stroke-width:2px
    linkStyle 39 stroke:#B6992D,stroke-width:2px
    linkStyle 40 stroke:#B6992D,stroke-width:2px
    linkStyle 41 stroke:#499894,stroke-width:2px
    linkStyle 42 stroke:#499894,stroke-width:2px
    linkStyle 43 stroke:#499894,stroke-width:2px
    linkStyle 44 stroke:#499894,stroke-width:2px
    linkStyle 45 stroke:#D37295,stroke-width:2px
    linkStyle 46 stroke:#A0CBE8,stroke-width:2px
    linkStyle 47 stroke:#A0CBE8,stroke-width:2px
    linkStyle 48 stroke:#FFBE7D,stroke-width:2px
    linkStyle 49 stroke:#FFBE7D,stroke-width:2px
    linkStyle 50 stroke:#FFBE7D,stroke-width:2px
    linkStyle 51 stroke:#FFBE7D,stroke-width:2px
    linkStyle 52 stroke:#FFBE7D,stroke-width:2px
    linkStyle 53 stroke:#FFBE7D,stroke-width:2px
    linkStyle 54 stroke:#FFBE7D,stroke-width:2px
    linkStyle 55 stroke:#D4A6C8,stroke-width:2px
    linkStyle 56 stroke:#D4A6C8,stroke-width:2px
    linkStyle 57 stroke:#4E79A7,stroke-width:2px
    linkStyle 58 stroke:#4E79A7,stroke-width:2px
    linkStyle 59 stroke:#F28E2B,stroke-width:2px
    linkStyle 60 stroke:#F28E2B,stroke-width:2px
    linkStyle 61 stroke:#F28E2B,stroke-width:2px
    linkStyle 62 stroke:#F28E2B,stroke-width:2px
    linkStyle 63 stroke:#F28E2B,stroke-width:2px
    linkStyle 64 stroke:#F28E2B,stroke-width:2px
    linkStyle 65 stroke:#F28E2B,stroke-width:2px
    linkStyle 66 stroke:#F28E2B,stroke-width:2px
    linkStyle 67 stroke:#F28E2B,stroke-width:2px
    linkStyle 68 stroke:#E15759,stroke-width:2px
    linkStyle 69 stroke:#E15759,stroke-width:2px
    linkStyle 70 stroke:#E15759,stroke-width:2px
    linkStyle 71 stroke:#E15759,stroke-width:2px
    linkStyle 72 stroke:#76B7B2,stroke-width:2px
    linkStyle 73 stroke:#76B7B2,stroke-width:2px
    linkStyle 74 stroke:#76B7B2,stroke-width:2px
    linkStyle 75 stroke:#76B7B2,stroke-width:2px
    linkStyle 76 stroke:#59A14F,stroke-width:2px
    linkStyle 77 stroke:#59A14F,stroke-width:2px
    linkStyle 78 stroke:#59A14F,stroke-width:2px
    linkStyle 79 stroke:#59A14F,stroke-width:2px
    linkStyle 80 stroke:#EDC948,stroke-width:2px
    linkStyle 81 stroke:#EDC948,stroke-width:2px
    linkStyle 82 stroke:#EDC948,stroke-width:2px
    linkStyle 83 stroke:#EDC948,stroke-width:2px
    linkStyle 84 stroke:#EDC948,stroke-width:2px
    linkStyle 85 stroke:#EDC948,stroke-width:2px
    linkStyle 86 stroke:#EDC948,stroke-width:2px
    linkStyle 87 stroke:#EDC948,stroke-width:2px
    linkStyle 88 stroke:#B07AA1,stroke-width:2px
    linkStyle 89 stroke:#B07AA1,stroke-width:2px
    linkStyle 90 stroke:#B07AA1,stroke-width:2px
    linkStyle 91 stroke:#B07AA1,stroke-width:2px
    linkStyle 92 stroke:#FF9DA7,stroke-width:2px
    linkStyle 93 stroke:#FF9DA7,stroke-width:2px
    linkStyle 94 stroke:#FF9DA7,stroke-width:2px
    linkStyle 95 stroke:#9C755F,stroke-width:2px
    linkStyle 96 stroke:#9C755F,stroke-width:2px
    linkStyle 97 stroke:#9C755F,stroke-width:2px
    linkStyle 98 stroke:#9C755F,stroke-width:2px
    linkStyle 99 stroke:#9C755F,stroke-width:2px
    linkStyle 100 stroke:#BAB0AC,stroke-width:2px
    linkStyle 101 stroke:#BAB0AC,stroke-width:2px
    linkStyle 102 stroke:#BAB0AC,stroke-width:2px
    linkStyle 103 stroke:#BAB0AC,stroke-width:2px
    linkStyle 104 stroke:#BAB0AC,stroke-width:2px
    linkStyle 105 stroke:#BAB0AC,stroke-width:2px
    linkStyle 106 stroke:#BAB0AC,stroke-width:2px
    linkStyle 107 stroke:#BAB0AC,stroke-width:2px
    linkStyle 108 stroke:#86BCB6,stroke-width:2px
    linkStyle 109 stroke:#8CD17D,stroke-width:2px
    linkStyle 110 stroke:#8CD17D,stroke-width:2px
    linkStyle 111 stroke:#B6992D,stroke-width:2px
    linkStyle 112 stroke:#B6992D,stroke-width:2px
    linkStyle 113 stroke:#B6992D,stroke-width:2px
    linkStyle 114 stroke:#499894,stroke-width:2px
    linkStyle 115 stroke:#499894,stroke-width:2px
    linkStyle 116 stroke:#D37295,stroke-width:2px
    linkStyle 117 stroke:#D37295,stroke-width:2px
    linkStyle 118 stroke:#D37295,stroke-width:2px
    linkStyle 119 stroke:#A0CBE8,stroke-width:2px
    linkStyle 120 stroke:#A0CBE8,stroke-width:2px
    linkStyle 121 stroke:#A0CBE8,stroke-width:2px
    linkStyle 122 stroke:#A0CBE8,stroke-width:2px
    linkStyle 123 stroke:#A0CBE8,stroke-width:2px
    linkStyle 124 stroke:#A0CBE8,stroke-width:2px
    linkStyle 125 stroke:#A0CBE8,stroke-width:2px
    linkStyle 126 stroke:#FFBE7D,stroke-width:2px
    linkStyle 127 stroke:#FFBE7D,stroke-width:2px
    linkStyle 128 stroke:#D4A6C8,stroke-width:2px
    linkStyle 129 stroke:#D4A6C8,stroke-width:2px
    linkStyle 130 stroke:#D4A6C8,stroke-width:2px
    linkStyle 131 stroke:#D4A6C8,stroke-width:2px
    linkStyle 132 stroke:#D4A6C8,stroke-width:2px
    linkStyle 133 stroke:#D4A6C8,stroke-width:2px
    linkStyle 134 stroke:#D4A6C8,stroke-width:2px
    linkStyle 135 stroke:#D4A6C8,stroke-width:2px
    linkStyle 136 stroke:#4E79A7,stroke-width:2px
    linkStyle 137 stroke:#4E79A7,stroke-width:2px
    linkStyle 138 stroke:#4E79A7,stroke-width:2px
    linkStyle 139 stroke:#4E79A7,stroke-width:2px
    linkStyle 140 stroke:#E15759,stroke-width:2px
    linkStyle 141 stroke:#E15759,stroke-width:2px
    linkStyle 142 stroke:#E15759,stroke-width:2px
    linkStyle 143 stroke:#E15759,stroke-width:2px
    linkStyle 144 stroke:#E15759,stroke-width:2px
    linkStyle 145 stroke:#E15759,stroke-width:2px
    linkStyle 146 stroke:#E15759,stroke-width:2px
    linkStyle 147 stroke:#E15759,stroke-width:2px
    linkStyle 148 stroke:#59A14F,stroke-width:2px
    linkStyle 149 stroke:#59A14F,stroke-width:2px
    linkStyle 150 stroke:#EDC948,stroke-width:2px
    linkStyle 151 stroke:#B07AA1,stroke-width:2px
    linkStyle 152 stroke:#B07AA1,stroke-width:2px
    linkStyle 153 stroke:#B07AA1,stroke-width:2px
    linkStyle 154 stroke:#B07AA1,stroke-width:2px
    linkStyle 155 stroke:#B07AA1,stroke-width:2px
    linkStyle 156 stroke:#FF9DA7,stroke-width:2px
    linkStyle 157 stroke:#FF9DA7,stroke-width:2px
    linkStyle 158 stroke:#FF9DA7,stroke-width:2px
    linkStyle 159 stroke:#FF9DA7,stroke-width:2px
    linkStyle 160 stroke:#FF9DA7,stroke-width:2px
    linkStyle 161 stroke:#9C755F,stroke-width:2px
    linkStyle 162 stroke:#9C755F,stroke-width:2px
    linkStyle 163 stroke:#86BCB6,stroke-width:2px
    linkStyle 164 stroke:#86BCB6,stroke-width:2px
    linkStyle 165 stroke:#86BCB6,stroke-width:2px
    linkStyle 166 stroke:#86BCB6,stroke-width:2px
    linkStyle 167 stroke:#86BCB6,stroke-width:2px
    linkStyle 168 stroke:#86BCB6,stroke-width:2px
    linkStyle 169 stroke:#86BCB6,stroke-width:2px
    linkStyle 170 stroke:#86BCB6,stroke-width:2px
    linkStyle 171 stroke:#86BCB6,stroke-width:2px
    linkStyle 172 stroke:#86BCB6,stroke-width:2px
    linkStyle 173 stroke:#8CD17D,stroke-width:2px
    linkStyle 174 stroke:#B6992D,stroke-width:2px
    linkStyle 175 stroke:#B6992D,stroke-width:2px
    linkStyle 176 stroke:#B6992D,stroke-width:2px
    linkStyle 177 stroke:#B6992D,stroke-width:2px
    linkStyle 178 stroke:#B6992D,stroke-width:2px
    linkStyle 179 stroke:#B6992D,stroke-width:2px
    linkStyle 180 stroke:#B6992D,stroke-width:2px
    linkStyle 181 stroke:#B6992D,stroke-width:2px
    linkStyle 182 stroke:#B6992D,stroke-width:2px
    linkStyle 183 stroke:#B6992D,stroke-width:2px
    linkStyle 184 stroke:#B6992D,stroke-width:2px
    linkStyle 185 stroke:#B6992D,stroke-width:2px
    linkStyle 186 stroke:#B6992D,stroke-width:2px
    linkStyle 187 stroke:#B6992D,stroke-width:2px
    linkStyle 188 stroke:#B6992D,stroke-width:2px
    linkStyle 189 stroke:#B6992D,stroke-width:2px
    linkStyle 190 stroke:#B6992D,stroke-width:2px
    linkStyle 191 stroke:#B6992D,stroke-width:2px
    linkStyle 192 stroke:#B6992D,stroke-width:2px
    linkStyle 193 stroke:#B6992D,stroke-width:2px
    linkStyle 194 stroke:#499894,stroke-width:2px
    linkStyle 195 stroke:#499894,stroke-width:2px
    linkStyle 196 stroke:#D37295,stroke-width:2px
    linkStyle 197 stroke:#D37295,stroke-width:2px
    linkStyle 198 stroke:#D37295,stroke-width:2px
    linkStyle 199 stroke:#A0CBE8,stroke-width:2px
    linkStyle 200 stroke:#A0CBE8,stroke-width:2px
    linkStyle 201 stroke:#A0CBE8,stroke-width:2px
    linkStyle 202 stroke:#A0CBE8,stroke-width:2px
    linkStyle 203 stroke:#A0CBE8,stroke-width:2px
    linkStyle 204 stroke:#A0CBE8,stroke-width:2px
    linkStyle 205 stroke:#A0CBE8,stroke-width:2px
    linkStyle 206 stroke:#A0CBE8,stroke-width:2px
    linkStyle 207 stroke:#A0CBE8,stroke-width:2px
```

---

## Per-Package Views

### Api Docs

```mermaid
flowchart TB
    subgraph Package[" "]
        api-docs["api-docs 🟢"]
    end
    subgraph Dependencies[" "]
        context["context 🟢🌐"]
        http["http 🟢🌐"]
        locator["locator 🟢"]
        schema["schema 🟢🌐"]
        websocket["websocket 🟢🌐"]
    end
    api-docs --> context
    api-docs --> http
    api-docs --> locator
    api-docs --> schema
    api-docs --> websocket
    style api-docs fill:#4E79A7,stroke:#4E79A7,color:#fff
    style context fill:#BAB0AC,stroke:#BAB0AC,color:#fff
    style http fill:#EDC948,stroke:#EDC948,color:#fff
    style locator fill:#86BCB6,stroke:#86BCB6,color:#fff
    style schema fill:#76B7B2,stroke:#76B7B2,color:#fff
    style websocket fill:#A0CBE8,stroke:#A0CBE8,color:#fff
    linkStyle 0 stroke:#4E79A7,stroke-width:2px
    linkStyle 1 stroke:#4E79A7,stroke-width:2px
    linkStyle 2 stroke:#4E79A7,stroke-width:2px
    linkStyle 3 stroke:#4E79A7,stroke-width:2px
    linkStyle 4 stroke:#4E79A7,stroke-width:2px
```

### Asyncapi

```mermaid
flowchart TB
    subgraph Package[" "]
        asyncapi["asyncapi 🟢"]
    end
    subgraph Dependencies[" "]
        http["http 🟢🌐"]
        locator["locator 🟢"]
        openapi["openapi 🟢🌐"]
        schema["schema 🟢🌐"]
        websocket["websocket 🟢🌐"]
    end
    asyncapi --> http
    asyncapi --> locator
    asyncapi --> openapi
    asyncapi --> schema
    asyncapi --> websocket
    style asyncapi fill:#F28E2B,stroke:#F28E2B,color:#fff
    style http fill:#EDC948,stroke:#EDC948,color:#fff
    style locator fill:#86BCB6,stroke:#86BCB6,color:#fff
    style openapi fill:#4E79A7,stroke:#4E79A7,color:#fff
    style schema fill:#76B7B2,stroke:#76B7B2,color:#fff
    style websocket fill:#A0CBE8,stroke:#A0CBE8,color:#fff
    linkStyle 0 stroke:#F28E2B,stroke-width:2px
    linkStyle 1 stroke:#F28E2B,stroke-width:2px
    linkStyle 2 stroke:#F28E2B,stroke-width:2px
    linkStyle 3 stroke:#F28E2B,stroke-width:2px
    linkStyle 4 stroke:#F28E2B,stroke-width:2px
```

### Auth

```mermaid
flowchart TB
    subgraph Dependents[" "]
        oauth["oauth 🟢🌐"]
    end
    subgraph Package[" "]
        auth["auth 🟢🌐"]
    end
    subgraph Dependencies[" "]
        http["http 🟢🌐"]
        schema["schema 🟢🌐"]
    end
    oauth --> auth
    auth --> http
    auth --> schema
    style auth fill:#E15759,stroke:#E15759,color:#fff
    style oauth fill:#D4A6C8,stroke:#D4A6C8,color:#fff
    style http fill:#EDC948,stroke:#EDC948,color:#fff
    style schema fill:#76B7B2,stroke:#76B7B2,color:#fff
    linkStyle 0 stroke:#D4A6C8,stroke-width:2px
    linkStyle 1 stroke:#E15759,stroke-width:2px
    linkStyle 2 stroke:#E15759,stroke-width:2px
```

### Channels

```mermaid
flowchart TB
    subgraph Dependents[" "]
        channels-redis["channels-redis 🟢"]
        testkit-vitest["testkit-vitest 🟢"]
    end
    subgraph Package[" "]
        channels["channels 🟢🌐"]
    end
    subgraph Dependencies[" "]
        common["common 🟢🌐"]
        context["context 🟢🌐"]
        http["http 🟢🌐"]
        locator["locator 🟢"]
        logger["logger 🟢🌐"]
        metrics["metrics 🟢"]
        schema["schema 🟢🌐"]
        websocket["websocket 🟢🌐"]
    end
    channels-redis --> channels
    testkit-vitest --> channels
    channels --> common
    channels --> context
    channels --> http
    channels --> locator
    channels --> logger
    channels --> metrics
    channels --> schema
    channels --> websocket
    style channels fill:#76B7B2,stroke:#76B7B2,color:#fff
    style channels-redis fill:#59A14F,stroke:#59A14F,color:#fff
    style testkit-vitest fill:#B6992D,stroke:#B6992D,color:#fff
    style common fill:#B07AA1,stroke:#B07AA1,color:#fff
    style context fill:#BAB0AC,stroke:#BAB0AC,color:#fff
    style http fill:#EDC948,stroke:#EDC948,color:#fff
    style locator fill:#86BCB6,stroke:#86BCB6,color:#fff
    style logger fill:#499894,stroke:#499894,color:#fff
    style metrics fill:#FFBE7D,stroke:#FFBE7D,color:#fff
    style schema fill:#76B7B2,stroke:#76B7B2,color:#fff
    style websocket fill:#A0CBE8,stroke:#A0CBE8,color:#fff
    linkStyle 0 stroke:#59A14F,stroke-width:2px
    linkStyle 1 stroke:#B6992D,stroke-width:2px
    linkStyle 2 stroke:#76B7B2,stroke-width:2px
    linkStyle 3 stroke:#76B7B2,stroke-width:2px
    linkStyle 4 stroke:#76B7B2,stroke-width:2px
    linkStyle 5 stroke:#76B7B2,stroke-width:2px
    linkStyle 6 stroke:#76B7B2,stroke-width:2px
    linkStyle 7 stroke:#76B7B2,stroke-width:2px
    linkStyle 8 stroke:#76B7B2,stroke-width:2px
    linkStyle 9 stroke:#76B7B2,stroke-width:2px
```

### Channels Redis

```mermaid
flowchart TB
    subgraph Package[" "]
        channels-redis["channels-redis 🟢"]
    end
    subgraph Dependencies[" "]
        channels["channels 🟢🌐"]
        common["common 🟢🌐"]
        config["config 🟢"]
        locator["locator 🟢"]
        logger["logger 🟢🌐"]
        schema["schema 🟢🌐"]
    end
    channels-redis --> channels
    channels-redis --> common
    channels-redis --> config
    channels-redis --> locator
    channels-redis --> logger
    channels-redis --> schema
    style channels-redis fill:#59A14F,stroke:#59A14F,color:#fff
    style channels fill:#76B7B2,stroke:#76B7B2,color:#fff
    style common fill:#B07AA1,stroke:#B07AA1,color:#fff
    style config fill:#FF9DA7,stroke:#FF9DA7,color:#fff
    style locator fill:#86BCB6,stroke:#86BCB6,color:#fff
    style logger fill:#499894,stroke:#499894,color:#fff
    style schema fill:#76B7B2,stroke:#76B7B2,color:#fff
    linkStyle 0 stroke:#59A14F,stroke-width:2px
    linkStyle 1 stroke:#59A14F,stroke-width:2px
    linkStyle 2 stroke:#59A14F,stroke-width:2px
    linkStyle 3 stroke:#59A14F,stroke-width:2px
    linkStyle 4 stroke:#59A14F,stroke-width:2px
    linkStyle 5 stroke:#59A14F,stroke-width:2px
```

### Cli

```mermaid
flowchart TB
    subgraph Package[" "]
        cli["cli "]
    end
    style cli fill:#EDC948,stroke:#EDC948,color:#fff
```

### Common

```mermaid
flowchart TB
    subgraph Dependents[" "]
        channels["channels 🟢🌐"]
        channels-redis["channels-redis 🟢"]
        config["config 🟢"]
        context["context 🟢🌐"]
        discovery-local["discovery-local 🟢"]
        events["events 🟢"]
        http["http 🟢🌐"]
        http-file["http-file 🟢🌐"]
        ipc["ipc 🟢"]
        locator["locator 🟢"]
        logger["logger 🟢🌐"]
        metrics["metrics 🟢"]
        runtime["runtime 🟢"]
        schema-benchmark["schema-benchmark 🟢"]
        sql["sql 🟢"]
        testkit["testkit 🟢"]
        testkit-vitest["testkit-vitest 🟢"]
        websocket["websocket 🟢🌐"]
    end
    subgraph Package[" "]
        common["common 🟢🌐"]
    end
    channels --> common
    channels-redis --> common
    config --> common
    context --> common
    discovery-local --> common
    events --> common
    http --> common
    http-file --> common
    ipc --> common
    locator --> common
    logger --> common
    metrics --> common
    runtime --> common
    schema-benchmark --> common
    sql --> common
    testkit --> common
    testkit-vitest --> common
    websocket --> common
    style common fill:#B07AA1,stroke:#B07AA1,color:#fff
    style channels fill:#76B7B2,stroke:#76B7B2,color:#fff
    style channels-redis fill:#59A14F,stroke:#59A14F,color:#fff
    style config fill:#FF9DA7,stroke:#FF9DA7,color:#fff
    style context fill:#BAB0AC,stroke:#BAB0AC,color:#fff
    style discovery-local fill:#FFBE7D,stroke:#FFBE7D,color:#fff
    style events fill:#F28E2B,stroke:#F28E2B,color:#fff
    style http fill:#EDC948,stroke:#EDC948,color:#fff
    style http-file fill:#B07AA1,stroke:#B07AA1,color:#fff
    style ipc fill:#9C755F,stroke:#9C755F,color:#fff
    style locator fill:#86BCB6,stroke:#86BCB6,color:#fff
    style logger fill:#499894,stroke:#499894,color:#fff
    style metrics fill:#FFBE7D,stroke:#FFBE7D,color:#fff
    style runtime fill:#E15759,stroke:#E15759,color:#fff
    style schema-benchmark fill:#59A14F,stroke:#59A14F,color:#fff
    style sql fill:#9C755F,stroke:#9C755F,color:#fff
    style testkit fill:#86BCB6,stroke:#86BCB6,color:#fff
    style testkit-vitest fill:#B6992D,stroke:#B6992D,color:#fff
    style websocket fill:#A0CBE8,stroke:#A0CBE8,color:#fff
    linkStyle 0 stroke:#76B7B2,stroke-width:2px
    linkStyle 1 stroke:#59A14F,stroke-width:2px
    linkStyle 2 stroke:#FF9DA7,stroke-width:2px
    linkStyle 3 stroke:#BAB0AC,stroke-width:2px
    linkStyle 4 stroke:#FFBE7D,stroke-width:2px
    linkStyle 5 stroke:#F28E2B,stroke-width:2px
    linkStyle 6 stroke:#EDC948,stroke-width:2px
    linkStyle 7 stroke:#B07AA1,stroke-width:2px
    linkStyle 8 stroke:#9C755F,stroke-width:2px
    linkStyle 9 stroke:#86BCB6,stroke-width:2px
    linkStyle 10 stroke:#499894,stroke-width:2px
    linkStyle 11 stroke:#FFBE7D,stroke-width:2px
    linkStyle 12 stroke:#E15759,stroke-width:2px
    linkStyle 13 stroke:#59A14F,stroke-width:2px
    linkStyle 14 stroke:#9C755F,stroke-width:2px
    linkStyle 15 stroke:#86BCB6,stroke-width:2px
    linkStyle 16 stroke:#B6992D,stroke-width:2px
    linkStyle 17 stroke:#A0CBE8,stroke-width:2px
```

### Config

```mermaid
flowchart TB
    subgraph Dependents[" "]
        channels-redis["channels-redis 🟢"]
        config-aws["config-aws 🟢"]
        db-dynamodb["db-dynamodb 🟢"]
        db-mysql["db-mysql 🟢"]
        db-postgre["db-postgre 🟢"]
        events["events 🟢"]
        events-aws["events-aws 🟢"]
        events-azure["events-azure 🟢"]
        events-gcp["events-gcp 🟢"]
        job["job 🟢"]
        service-auth["service-auth 🟢🌐"]
        service-auth-aws["service-auth-aws 🟢🌐"]
        testkit-vitest["testkit-vitest 🟢"]
    end
    subgraph Package[" "]
        config["config 🟢"]
    end
    subgraph Dependencies[" "]
        common["common 🟢🌐"]
        locator["locator 🟢"]
        logger["logger 🟢🌐"]
        schema["schema 🟢🌐"]
    end
    channels-redis --> config
    config-aws --> config
    db-dynamodb --> config
    db-mysql --> config
    db-postgre --> config
    events --> config
    events-aws --> config
    events-azure --> config
    events-gcp --> config
    job --> config
    service-auth --> config
    service-auth-aws --> config
    testkit-vitest --> config
    config --> common
    config --> locator
    config --> logger
    config --> schema
    style config fill:#FF9DA7,stroke:#FF9DA7,color:#fff
    style channels-redis fill:#59A14F,stroke:#59A14F,color:#fff
    style config-aws fill:#9C755F,stroke:#9C755F,color:#fff
    style db-dynamodb fill:#8CD17D,stroke:#8CD17D,color:#fff
    style db-mysql fill:#B6992D,stroke:#B6992D,color:#fff
    style db-postgre fill:#499894,stroke:#499894,color:#fff
    style events fill:#F28E2B,stroke:#F28E2B,color:#fff
    style events-aws fill:#E15759,stroke:#E15759,color:#fff
    style events-azure fill:#76B7B2,stroke:#76B7B2,color:#fff
    style events-gcp fill:#59A14F,stroke:#59A14F,color:#fff
    style job fill:#BAB0AC,stroke:#BAB0AC,color:#fff
    style service-auth fill:#B07AA1,stroke:#B07AA1,color:#fff
    style service-auth-aws fill:#FF9DA7,stroke:#FF9DA7,color:#fff
    style testkit-vitest fill:#B6992D,stroke:#B6992D,color:#fff
    style common fill:#B07AA1,stroke:#B07AA1,color:#fff
    style locator fill:#86BCB6,stroke:#86BCB6,color:#fff
    style logger fill:#499894,stroke:#499894,color:#fff
    style schema fill:#76B7B2,stroke:#76B7B2,color:#fff
    linkStyle 0 stroke:#59A14F,stroke-width:2px
    linkStyle 1 stroke:#9C755F,stroke-width:2px
    linkStyle 2 stroke:#8CD17D,stroke-width:2px
    linkStyle 3 stroke:#B6992D,stroke-width:2px
    linkStyle 4 stroke:#499894,stroke-width:2px
    linkStyle 5 stroke:#F28E2B,stroke-width:2px
    linkStyle 6 stroke:#E15759,stroke-width:2px
    linkStyle 7 stroke:#76B7B2,stroke-width:2px
    linkStyle 8 stroke:#59A14F,stroke-width:2px
    linkStyle 9 stroke:#BAB0AC,stroke-width:2px
    linkStyle 10 stroke:#B07AA1,stroke-width:2px
    linkStyle 11 stroke:#FF9DA7,stroke-width:2px
    linkStyle 12 stroke:#B6992D,stroke-width:2px
    linkStyle 13 stroke:#FF9DA7,stroke-width:2px
    linkStyle 14 stroke:#FF9DA7,stroke-width:2px
    linkStyle 15 stroke:#FF9DA7,stroke-width:2px
    linkStyle 16 stroke:#FF9DA7,stroke-width:2px
```

### Config Aws

```mermaid
flowchart TB
    subgraph Package[" "]
        config-aws["config-aws 🟢"]
    end
    subgraph Dependencies[" "]
        config["config 🟢"]
    end
    config-aws --> config
    style config-aws fill:#9C755F,stroke:#9C755F,color:#fff
    style config fill:#FF9DA7,stroke:#FF9DA7,color:#fff
    linkStyle 0 stroke:#9C755F,stroke-width:2px
```

### Context

```mermaid
flowchart TB
    subgraph Dependents[" "]
        api-docs["api-docs 🟢"]
        channels["channels 🟢🌐"]
        events["events 🟢"]
        http["http 🟢🌐"]
        http-file["http-file 🟢🌐"]
        intl["intl 🟢🌐"]
        job["job 🟢"]
        mcp["mcp 🟢🌐"]
        oauth["oauth 🟢🌐"]
        openapi["openapi 🟢🌐"]
        runtime["runtime 🟢"]
        service-auth["service-auth 🟢🌐"]
        service-auth-aws["service-auth-aws 🟢🌐"]
        testkit["testkit 🟢"]
        trace["trace 🟢🌐"]
        trace-http["trace-http 🟢"]
        websocket["websocket 🟢🌐"]
    end
    subgraph Package[" "]
        context["context 🟢🌐"]
    end
    subgraph Dependencies[" "]
        common["common 🟢🌐"]
        schema["schema 🟢🌐"]
    end
    api-docs --> context
    channels --> context
    events --> context
    http --> context
    http-file --> context
    intl --> context
    job --> context
    mcp --> context
    oauth --> context
    openapi --> context
    runtime --> context
    service-auth --> context
    service-auth-aws --> context
    testkit --> context
    trace --> context
    trace-http --> context
    websocket --> context
    context --> common
    context --> schema
    style context fill:#BAB0AC,stroke:#BAB0AC,color:#fff
    style api-docs fill:#4E79A7,stroke:#4E79A7,color:#fff
    style channels fill:#76B7B2,stroke:#76B7B2,color:#fff
    style events fill:#F28E2B,stroke:#F28E2B,color:#fff
    style http fill:#EDC948,stroke:#EDC948,color:#fff
    style http-file fill:#B07AA1,stroke:#B07AA1,color:#fff
    style intl fill:#FF9DA7,stroke:#FF9DA7,color:#fff
    style job fill:#BAB0AC,stroke:#BAB0AC,color:#fff
    style mcp fill:#A0CBE8,stroke:#A0CBE8,color:#fff
    style oauth fill:#D4A6C8,stroke:#D4A6C8,color:#fff
    style openapi fill:#4E79A7,stroke:#4E79A7,color:#fff
    style runtime fill:#E15759,stroke:#E15759,color:#fff
    style service-auth fill:#B07AA1,stroke:#B07AA1,color:#fff
    style service-auth-aws fill:#FF9DA7,stroke:#FF9DA7,color:#fff
    style testkit fill:#86BCB6,stroke:#86BCB6,color:#fff
    style trace fill:#499894,stroke:#499894,color:#fff
    style trace-http fill:#D37295,stroke:#D37295,color:#fff
    style websocket fill:#A0CBE8,stroke:#A0CBE8,color:#fff
    style common fill:#B07AA1,stroke:#B07AA1,color:#fff
    style schema fill:#76B7B2,stroke:#76B7B2,color:#fff
    linkStyle 0 stroke:#4E79A7,stroke-width:2px
    linkStyle 1 stroke:#76B7B2,stroke-width:2px
    linkStyle 2 stroke:#F28E2B,stroke-width:2px
    linkStyle 3 stroke:#EDC948,stroke-width:2px
    linkStyle 4 stroke:#B07AA1,stroke-width:2px
    linkStyle 5 stroke:#FF9DA7,stroke-width:2px
    linkStyle 6 stroke:#BAB0AC,stroke-width:2px
    linkStyle 7 stroke:#A0CBE8,stroke-width:2px
    linkStyle 8 stroke:#D4A6C8,stroke-width:2px
    linkStyle 9 stroke:#4E79A7,stroke-width:2px
    linkStyle 10 stroke:#E15759,stroke-width:2px
    linkStyle 11 stroke:#B07AA1,stroke-width:2px
    linkStyle 12 stroke:#FF9DA7,stroke-width:2px
    linkStyle 13 stroke:#86BCB6,stroke-width:2px
    linkStyle 14 stroke:#499894,stroke-width:2px
    linkStyle 15 stroke:#D37295,stroke-width:2px
    linkStyle 16 stroke:#A0CBE8,stroke-width:2px
    linkStyle 17 stroke:#BAB0AC,stroke-width:2px
    linkStyle 18 stroke:#BAB0AC,stroke-width:2px
```

### Create Starter

```mermaid
flowchart TB
    subgraph Package[" "]
        create-starter["create-starter "]
    end
    style create-starter fill:#86BCB6,stroke:#86BCB6,color:#fff
```

### Db Dynamodb

```mermaid
flowchart TB
    subgraph Dependents[" "]
        lock-dynamodb["lock-dynamodb 🟢"]
        oauth["oauth 🟢🌐"]
        testkit-vitest["testkit-vitest 🟢"]
    end
    subgraph Package[" "]
        db-dynamodb["db-dynamodb 🟢"]
    end
    subgraph Dependencies[" "]
        config["config 🟢"]
        locator["locator 🟢"]
        logger["logger 🟢🌐"]
        schema["schema 🟢🌐"]
    end
    lock-dynamodb --> db-dynamodb
    oauth --> db-dynamodb
    testkit-vitest --> db-dynamodb
    db-dynamodb --> config
    db-dynamodb --> locator
    db-dynamodb --> logger
    db-dynamodb --> schema
    style db-dynamodb fill:#8CD17D,stroke:#8CD17D,color:#fff
    style lock-dynamodb fill:#B6992D,stroke:#B6992D,color:#fff
    style oauth fill:#D4A6C8,stroke:#D4A6C8,color:#fff
    style testkit-vitest fill:#B6992D,stroke:#B6992D,color:#fff
    style config fill:#FF9DA7,stroke:#FF9DA7,color:#fff
    style locator fill:#86BCB6,stroke:#86BCB6,color:#fff
    style logger fill:#499894,stroke:#499894,color:#fff
    style schema fill:#76B7B2,stroke:#76B7B2,color:#fff
    linkStyle 0 stroke:#B6992D,stroke-width:2px
    linkStyle 1 stroke:#D4A6C8,stroke-width:2px
    linkStyle 2 stroke:#B6992D,stroke-width:2px
    linkStyle 3 stroke:#8CD17D,stroke-width:2px
    linkStyle 4 stroke:#8CD17D,stroke-width:2px
    linkStyle 5 stroke:#8CD17D,stroke-width:2px
    linkStyle 6 stroke:#8CD17D,stroke-width:2px
```

### Db Mysql

```mermaid
flowchart TB
    subgraph Dependents[" "]
        testkit-vitest["testkit-vitest 🟢"]
    end
    subgraph Package[" "]
        db-mysql["db-mysql 🟢"]
    end
    subgraph Dependencies[" "]
        config["config 🟢"]
        locator["locator 🟢"]
        logger["logger 🟢🌐"]
        schema["schema 🟢🌐"]
    end
    testkit-vitest --> db-mysql
    db-mysql --> config
    db-mysql --> locator
    db-mysql --> logger
    db-mysql --> schema
    style db-mysql fill:#B6992D,stroke:#B6992D,color:#fff
    style testkit-vitest fill:#B6992D,stroke:#B6992D,color:#fff
    style config fill:#FF9DA7,stroke:#FF9DA7,color:#fff
    style locator fill:#86BCB6,stroke:#86BCB6,color:#fff
    style logger fill:#499894,stroke:#499894,color:#fff
    style schema fill:#76B7B2,stroke:#76B7B2,color:#fff
    linkStyle 0 stroke:#B6992D,stroke-width:2px
    linkStyle 1 stroke:#B6992D,stroke-width:2px
    linkStyle 2 stroke:#B6992D,stroke-width:2px
    linkStyle 3 stroke:#B6992D,stroke-width:2px
    linkStyle 4 stroke:#B6992D,stroke-width:2px
```

### Db Postgre

```mermaid
flowchart TB
    subgraph Dependents[" "]
        testkit-vitest["testkit-vitest 🟢"]
    end
    subgraph Package[" "]
        db-postgre["db-postgre 🟢"]
    end
    subgraph Dependencies[" "]
        config["config 🟢"]
        locator["locator 🟢"]
        logger["logger 🟢🌐"]
        schema["schema 🟢🌐"]
    end
    testkit-vitest --> db-postgre
    db-postgre --> config
    db-postgre --> locator
    db-postgre --> logger
    db-postgre --> schema
    style db-postgre fill:#499894,stroke:#499894,color:#fff
    style testkit-vitest fill:#B6992D,stroke:#B6992D,color:#fff
    style config fill:#FF9DA7,stroke:#FF9DA7,color:#fff
    style locator fill:#86BCB6,stroke:#86BCB6,color:#fff
    style logger fill:#499894,stroke:#499894,color:#fff
    style schema fill:#76B7B2,stroke:#76B7B2,color:#fff
    linkStyle 0 stroke:#B6992D,stroke-width:2px
    linkStyle 1 stroke:#499894,stroke-width:2px
    linkStyle 2 stroke:#499894,stroke-width:2px
    linkStyle 3 stroke:#499894,stroke-width:2px
    linkStyle 4 stroke:#499894,stroke-width:2px
```

### Discovery

```mermaid
flowchart TB
    subgraph Dependents[" "]
        discovery-kubernetes["discovery-kubernetes 🟢"]
        discovery-local["discovery-local 🟢"]
        discovery-migration["discovery-migration 🟢"]
        discovery-static["discovery-static 🟢"]
        events["events 🟢"]
        http["http 🟢🌐"]
        oauth["oauth 🟢🌐"]
        runtime["runtime 🟢"]
        testkit-vitest["testkit-vitest 🟢"]
        websocket["websocket 🟢🌐"]
    end
    subgraph Package[" "]
        discovery["discovery 🟢"]
    end
    subgraph Dependencies[" "]
        locator["locator 🟢"]
    end
    discovery-kubernetes --> discovery
    discovery-local --> discovery
    discovery-migration --> discovery
    discovery-static --> discovery
    events --> discovery
    http --> discovery
    oauth --> discovery
    runtime --> discovery
    testkit-vitest --> discovery
    websocket --> discovery
    discovery --> locator
    style discovery fill:#D37295,stroke:#D37295,color:#fff
    style discovery-kubernetes fill:#A0CBE8,stroke:#A0CBE8,color:#fff
    style discovery-local fill:#FFBE7D,stroke:#FFBE7D,color:#fff
    style discovery-migration fill:#D4A6C8,stroke:#D4A6C8,color:#fff
    style discovery-static fill:#4E79A7,stroke:#4E79A7,color:#fff
    style events fill:#F28E2B,stroke:#F28E2B,color:#fff
    style http fill:#EDC948,stroke:#EDC948,color:#fff
    style oauth fill:#D4A6C8,stroke:#D4A6C8,color:#fff
    style runtime fill:#E15759,stroke:#E15759,color:#fff
    style testkit-vitest fill:#B6992D,stroke:#B6992D,color:#fff
    style websocket fill:#A0CBE8,stroke:#A0CBE8,color:#fff
    style locator fill:#86BCB6,stroke:#86BCB6,color:#fff
    linkStyle 0 stroke:#A0CBE8,stroke-width:2px
    linkStyle 1 stroke:#FFBE7D,stroke-width:2px
    linkStyle 2 stroke:#D4A6C8,stroke-width:2px
    linkStyle 3 stroke:#4E79A7,stroke-width:2px
    linkStyle 4 stroke:#F28E2B,stroke-width:2px
    linkStyle 5 stroke:#EDC948,stroke-width:2px
    linkStyle 6 stroke:#D4A6C8,stroke-width:2px
    linkStyle 7 stroke:#E15759,stroke-width:2px
    linkStyle 8 stroke:#B6992D,stroke-width:2px
    linkStyle 9 stroke:#A0CBE8,stroke-width:2px
    linkStyle 10 stroke:#D37295,stroke-width:2px
```

### Discovery Kubernetes

```mermaid
flowchart TB
    subgraph Package[" "]
        discovery-kubernetes["discovery-kubernetes 🟢"]
    end
    subgraph Dependencies[" "]
        discovery["discovery 🟢"]
        logger["logger 🟢🌐"]
    end
    discovery-kubernetes --> discovery
    discovery-kubernetes --> logger
    style discovery-kubernetes fill:#A0CBE8,stroke:#A0CBE8,color:#fff
    style discovery fill:#D37295,stroke:#D37295,color:#fff
    style logger fill:#499894,stroke:#499894,color:#fff
    linkStyle 0 stroke:#A0CBE8,stroke-width:2px
    linkStyle 1 stroke:#A0CBE8,stroke-width:2px
```

### Discovery Local

```mermaid
flowchart TB
    subgraph Dependents[" "]
        runtime["runtime 🟢"]
        testkit-vitest["testkit-vitest 🟢"]
    end
    subgraph Package[" "]
        discovery-local["discovery-local 🟢"]
    end
    subgraph Dependencies[" "]
        common["common 🟢🌐"]
        discovery["discovery 🟢"]
        ipc["ipc 🟢"]
        locator["locator 🟢"]
        logger["logger 🟢🌐"]
        logger-console["logger-console 🟢"]
        schema["schema 🟢🌐"]
    end
    runtime --> discovery-local
    testkit-vitest --> discovery-local
    discovery-local --> common
    discovery-local --> discovery
    discovery-local --> ipc
    discovery-local --> locator
    discovery-local --> logger
    discovery-local --> logger-console
    discovery-local --> schema
    style discovery-local fill:#FFBE7D,stroke:#FFBE7D,color:#fff
    style runtime fill:#E15759,stroke:#E15759,color:#fff
    style testkit-vitest fill:#B6992D,stroke:#B6992D,color:#fff
    style common fill:#B07AA1,stroke:#B07AA1,color:#fff
    style discovery fill:#D37295,stroke:#D37295,color:#fff
    style ipc fill:#9C755F,stroke:#9C755F,color:#fff
    style locator fill:#86BCB6,stroke:#86BCB6,color:#fff
    style logger fill:#499894,stroke:#499894,color:#fff
    style logger-console fill:#D37295,stroke:#D37295,color:#fff
    style schema fill:#76B7B2,stroke:#76B7B2,color:#fff
    linkStyle 0 stroke:#E15759,stroke-width:2px
    linkStyle 1 stroke:#B6992D,stroke-width:2px
    linkStyle 2 stroke:#FFBE7D,stroke-width:2px
    linkStyle 3 stroke:#FFBE7D,stroke-width:2px
    linkStyle 4 stroke:#FFBE7D,stroke-width:2px
    linkStyle 5 stroke:#FFBE7D,stroke-width:2px
    linkStyle 6 stroke:#FFBE7D,stroke-width:2px
    linkStyle 7 stroke:#FFBE7D,stroke-width:2px
    linkStyle 8 stroke:#FFBE7D,stroke-width:2px
```

### Discovery Migration

```mermaid
flowchart TB
    subgraph Package[" "]
        discovery-migration["discovery-migration 🟢"]
    end
    subgraph Dependencies[" "]
        discovery["discovery 🟢"]
        logger["logger 🟢🌐"]
    end
    discovery-migration --> discovery
    discovery-migration --> logger
    style discovery-migration fill:#D4A6C8,stroke:#D4A6C8,color:#fff
    style discovery fill:#D37295,stroke:#D37295,color:#fff
    style logger fill:#499894,stroke:#499894,color:#fff
    linkStyle 0 stroke:#D4A6C8,stroke-width:2px
    linkStyle 1 stroke:#D4A6C8,stroke-width:2px
```

### Discovery Static

```mermaid
flowchart TB
    subgraph Package[" "]
        discovery-static["discovery-static 🟢"]
    end
    subgraph Dependencies[" "]
        discovery["discovery 🟢"]
        logger["logger 🟢🌐"]
    end
    discovery-static --> discovery
    discovery-static --> logger
    style discovery-static fill:#4E79A7,stroke:#4E79A7,color:#fff
    style discovery fill:#D37295,stroke:#D37295,color:#fff
    style logger fill:#499894,stroke:#499894,color:#fff
    linkStyle 0 stroke:#4E79A7,stroke-width:2px
    linkStyle 1 stroke:#4E79A7,stroke-width:2px
```

### Events

```mermaid
flowchart TB
    subgraph Dependents[" "]
        events-aws["events-aws 🟢"]
        events-azure["events-azure 🟢"]
        events-gcp["events-gcp 🟢"]
    end
    subgraph Package[" "]
        events["events 🟢"]
    end
    subgraph Dependencies[" "]
        common["common 🟢🌐"]
        config["config 🟢"]
        context["context 🟢🌐"]
        discovery["discovery 🟢"]
        locator["locator 🟢"]
        logger["logger 🟢🌐"]
        metrics["metrics 🟢"]
        schema["schema 🟢🌐"]
        trace["trace 🟢🌐"]
    end
    events-aws --> events
    events-azure --> events
    events-gcp --> events
    events --> common
    events --> config
    events --> context
    events --> discovery
    events --> locator
    events --> logger
    events --> metrics
    events --> schema
    events --> trace
    style events fill:#F28E2B,stroke:#F28E2B,color:#fff
    style events-aws fill:#E15759,stroke:#E15759,color:#fff
    style events-azure fill:#76B7B2,stroke:#76B7B2,color:#fff
    style events-gcp fill:#59A14F,stroke:#59A14F,color:#fff
    style common fill:#B07AA1,stroke:#B07AA1,color:#fff
    style config fill:#FF9DA7,stroke:#FF9DA7,color:#fff
    style context fill:#BAB0AC,stroke:#BAB0AC,color:#fff
    style discovery fill:#D37295,stroke:#D37295,color:#fff
    style locator fill:#86BCB6,stroke:#86BCB6,color:#fff
    style logger fill:#499894,stroke:#499894,color:#fff
    style metrics fill:#FFBE7D,stroke:#FFBE7D,color:#fff
    style schema fill:#76B7B2,stroke:#76B7B2,color:#fff
    style trace fill:#499894,stroke:#499894,color:#fff
    linkStyle 0 stroke:#E15759,stroke-width:2px
    linkStyle 1 stroke:#76B7B2,stroke-width:2px
    linkStyle 2 stroke:#59A14F,stroke-width:2px
    linkStyle 3 stroke:#F28E2B,stroke-width:2px
    linkStyle 4 stroke:#F28E2B,stroke-width:2px
    linkStyle 5 stroke:#F28E2B,stroke-width:2px
    linkStyle 6 stroke:#F28E2B,stroke-width:2px
    linkStyle 7 stroke:#F28E2B,stroke-width:2px
    linkStyle 8 stroke:#F28E2B,stroke-width:2px
    linkStyle 9 stroke:#F28E2B,stroke-width:2px
    linkStyle 10 stroke:#F28E2B,stroke-width:2px
    linkStyle 11 stroke:#F28E2B,stroke-width:2px
```

### Events Aws

```mermaid
flowchart TB
    subgraph Package[" "]
        events-aws["events-aws 🟢"]
    end
    subgraph Dependencies[" "]
        config["config 🟢"]
        events["events 🟢"]
        logger["logger 🟢🌐"]
        schema["schema 🟢🌐"]
    end
    events-aws --> config
    events-aws --> events
    events-aws --> logger
    events-aws --> schema
    style events-aws fill:#E15759,stroke:#E15759,color:#fff
    style config fill:#FF9DA7,stroke:#FF9DA7,color:#fff
    style events fill:#F28E2B,stroke:#F28E2B,color:#fff
    style logger fill:#499894,stroke:#499894,color:#fff
    style schema fill:#76B7B2,stroke:#76B7B2,color:#fff
    linkStyle 0 stroke:#E15759,stroke-width:2px
    linkStyle 1 stroke:#E15759,stroke-width:2px
    linkStyle 2 stroke:#E15759,stroke-width:2px
    linkStyle 3 stroke:#E15759,stroke-width:2px
```

### Events Azure

```mermaid
flowchart TB
    subgraph Package[" "]
        events-azure["events-azure 🟢"]
    end
    subgraph Dependencies[" "]
        config["config 🟢"]
        events["events 🟢"]
        logger["logger 🟢🌐"]
        schema["schema 🟢🌐"]
    end
    events-azure --> config
    events-azure --> events
    events-azure --> logger
    events-azure --> schema
    style events-azure fill:#76B7B2,stroke:#76B7B2,color:#fff
    style config fill:#FF9DA7,stroke:#FF9DA7,color:#fff
    style events fill:#F28E2B,stroke:#F28E2B,color:#fff
    style logger fill:#499894,stroke:#499894,color:#fff
    style schema fill:#76B7B2,stroke:#76B7B2,color:#fff
    linkStyle 0 stroke:#76B7B2,stroke-width:2px
    linkStyle 1 stroke:#76B7B2,stroke-width:2px
    linkStyle 2 stroke:#76B7B2,stroke-width:2px
    linkStyle 3 stroke:#76B7B2,stroke-width:2px
```

### Events Gcp

```mermaid
flowchart TB
    subgraph Package[" "]
        events-gcp["events-gcp 🟢"]
    end
    subgraph Dependencies[" "]
        config["config 🟢"]
        events["events 🟢"]
        logger["logger 🟢🌐"]
        schema["schema 🟢🌐"]
    end
    events-gcp --> config
    events-gcp --> events
    events-gcp --> logger
    events-gcp --> schema
    style events-gcp fill:#59A14F,stroke:#59A14F,color:#fff
    style config fill:#FF9DA7,stroke:#FF9DA7,color:#fff
    style events fill:#F28E2B,stroke:#F28E2B,color:#fff
    style logger fill:#499894,stroke:#499894,color:#fff
    style schema fill:#76B7B2,stroke:#76B7B2,color:#fff
    linkStyle 0 stroke:#59A14F,stroke-width:2px
    linkStyle 1 stroke:#59A14F,stroke-width:2px
    linkStyle 2 stroke:#59A14F,stroke-width:2px
    linkStyle 3 stroke:#59A14F,stroke-width:2px
```

### Http

```mermaid
flowchart TB
    subgraph Dependents[" "]
        api-docs["api-docs 🟢"]
        asyncapi["asyncapi 🟢"]
        auth["auth 🟢🌐"]
        channels["channels 🟢🌐"]
        http-file["http-file 🟢🌐"]
        mcp["mcp 🟢🌐"]
        oauth["oauth 🟢🌐"]
        openapi["openapi 🟢🌐"]
        service-auth["service-auth 🟢🌐"]
        service-auth-aws["service-auth-aws 🟢🌐"]
        testkit-vitest["testkit-vitest 🟢"]
        websocket["websocket 🟢🌐"]
    end
    subgraph Package[" "]
        http["http 🟢🌐"]
    end
    subgraph Dependencies[" "]
        common["common 🟢🌐"]
        context["context 🟢🌐"]
        discovery["discovery 🟢"]
        locator["locator 🟢"]
        logger["logger 🟢🌐"]
        metrics["metrics 🟢"]
        schema["schema 🟢🌐"]
        trace["trace 🟢🌐"]
    end
    api-docs --> http
    asyncapi --> http
    auth --> http
    channels --> http
    http-file --> http
    mcp --> http
    oauth --> http
    openapi --> http
    service-auth --> http
    service-auth-aws --> http
    testkit-vitest --> http
    websocket --> http
    http --> common
    http --> context
    http --> discovery
    http --> locator
    http --> logger
    http --> metrics
    http --> schema
    http --> trace
    style http fill:#EDC948,stroke:#EDC948,color:#fff
    style api-docs fill:#4E79A7,stroke:#4E79A7,color:#fff
    style asyncapi fill:#F28E2B,stroke:#F28E2B,color:#fff
    style auth fill:#E15759,stroke:#E15759,color:#fff
    style channels fill:#76B7B2,stroke:#76B7B2,color:#fff
    style http-file fill:#B07AA1,stroke:#B07AA1,color:#fff
    style mcp fill:#A0CBE8,stroke:#A0CBE8,color:#fff
    style oauth fill:#D4A6C8,stroke:#D4A6C8,color:#fff
    style openapi fill:#4E79A7,stroke:#4E79A7,color:#fff
    style service-auth fill:#B07AA1,stroke:#B07AA1,color:#fff
    style service-auth-aws fill:#FF9DA7,stroke:#FF9DA7,color:#fff
    style testkit-vitest fill:#B6992D,stroke:#B6992D,color:#fff
    style websocket fill:#A0CBE8,stroke:#A0CBE8,color:#fff
    style common fill:#B07AA1,stroke:#B07AA1,color:#fff
    style context fill:#BAB0AC,stroke:#BAB0AC,color:#fff
    style discovery fill:#D37295,stroke:#D37295,color:#fff
    style locator fill:#86BCB6,stroke:#86BCB6,color:#fff
    style logger fill:#499894,stroke:#499894,color:#fff
    style metrics fill:#FFBE7D,stroke:#FFBE7D,color:#fff
    style schema fill:#76B7B2,stroke:#76B7B2,color:#fff
    style trace fill:#499894,stroke:#499894,color:#fff
    linkStyle 0 stroke:#4E79A7,stroke-width:2px
    linkStyle 1 stroke:#F28E2B,stroke-width:2px
    linkStyle 2 stroke:#E15759,stroke-width:2px
    linkStyle 3 stroke:#76B7B2,stroke-width:2px
    linkStyle 4 stroke:#B07AA1,stroke-width:2px
    linkStyle 5 stroke:#A0CBE8,stroke-width:2px
    linkStyle 6 stroke:#D4A6C8,stroke-width:2px
    linkStyle 7 stroke:#4E79A7,stroke-width:2px
    linkStyle 8 stroke:#B07AA1,stroke-width:2px
    linkStyle 9 stroke:#FF9DA7,stroke-width:2px
    linkStyle 10 stroke:#B6992D,stroke-width:2px
    linkStyle 11 stroke:#A0CBE8,stroke-width:2px
    linkStyle 12 stroke:#EDC948,stroke-width:2px
    linkStyle 13 stroke:#EDC948,stroke-width:2px
    linkStyle 14 stroke:#EDC948,stroke-width:2px
    linkStyle 15 stroke:#EDC948,stroke-width:2px
    linkStyle 16 stroke:#EDC948,stroke-width:2px
    linkStyle 17 stroke:#EDC948,stroke-width:2px
    linkStyle 18 stroke:#EDC948,stroke-width:2px
    linkStyle 19 stroke:#EDC948,stroke-width:2px
```

### Http File

```mermaid
flowchart TB
    subgraph Package[" "]
        http-file["http-file 🟢🌐"]
    end
    subgraph Dependencies[" "]
        common["common 🟢🌐"]
        context["context 🟢🌐"]
        http["http 🟢🌐"]
        schema["schema 🟢🌐"]
    end
    http-file --> common
    http-file --> context
    http-file --> http
    http-file --> schema
    style http-file fill:#B07AA1,stroke:#B07AA1,color:#fff
    style common fill:#B07AA1,stroke:#B07AA1,color:#fff
    style context fill:#BAB0AC,stroke:#BAB0AC,color:#fff
    style http fill:#EDC948,stroke:#EDC948,color:#fff
    style schema fill:#76B7B2,stroke:#76B7B2,color:#fff
    linkStyle 0 stroke:#B07AA1,stroke-width:2px
    linkStyle 1 stroke:#B07AA1,stroke-width:2px
    linkStyle 2 stroke:#B07AA1,stroke-width:2px
    linkStyle 3 stroke:#B07AA1,stroke-width:2px
```

### Intl

```mermaid
flowchart TB
    subgraph Package[" "]
        intl["intl 🟢🌐"]
    end
    subgraph Dependencies[" "]
        context["context 🟢🌐"]
        locator["locator 🟢"]
        schema["schema 🟢🌐"]
    end
    intl --> context
    intl --> locator
    intl --> schema
    style intl fill:#FF9DA7,stroke:#FF9DA7,color:#fff
    style context fill:#BAB0AC,stroke:#BAB0AC,color:#fff
    style locator fill:#86BCB6,stroke:#86BCB6,color:#fff
    style schema fill:#76B7B2,stroke:#76B7B2,color:#fff
    linkStyle 0 stroke:#FF9DA7,stroke-width:2px
    linkStyle 1 stroke:#FF9DA7,stroke-width:2px
    linkStyle 2 stroke:#FF9DA7,stroke-width:2px
```

### Ipc

```mermaid
flowchart TB
    subgraph Dependents[" "]
        discovery-local["discovery-local 🟢"]
        testkit["testkit 🟢"]
        testkit-vitest["testkit-vitest 🟢"]
    end
    subgraph Package[" "]
        ipc["ipc 🟢"]
    end
    subgraph Dependencies[" "]
        common["common 🟢🌐"]
        locator["locator 🟢"]
        logger["logger 🟢🌐"]
        schema["schema 🟢🌐"]
        trace["trace 🟢🌐"]
    end
    discovery-local --> ipc
    testkit --> ipc
    testkit-vitest --> ipc
    ipc --> common
    ipc --> locator
    ipc --> logger
    ipc --> schema
    ipc --> trace
    style ipc fill:#9C755F,stroke:#9C755F,color:#fff
    style discovery-local fill:#FFBE7D,stroke:#FFBE7D,color:#fff
    style testkit fill:#86BCB6,stroke:#86BCB6,color:#fff
    style testkit-vitest fill:#B6992D,stroke:#B6992D,color:#fff
    style common fill:#B07AA1,stroke:#B07AA1,color:#fff
    style locator fill:#86BCB6,stroke:#86BCB6,color:#fff
    style logger fill:#499894,stroke:#499894,color:#fff
    style schema fill:#76B7B2,stroke:#76B7B2,color:#fff
    style trace fill:#499894,stroke:#499894,color:#fff
    linkStyle 0 stroke:#FFBE7D,stroke-width:2px
    linkStyle 1 stroke:#86BCB6,stroke-width:2px
    linkStyle 2 stroke:#B6992D,stroke-width:2px
    linkStyle 3 stroke:#9C755F,stroke-width:2px
    linkStyle 4 stroke:#9C755F,stroke-width:2px
    linkStyle 5 stroke:#9C755F,stroke-width:2px
    linkStyle 6 stroke:#9C755F,stroke-width:2px
    linkStyle 7 stroke:#9C755F,stroke-width:2px
```

### Job

```mermaid
flowchart TB
    subgraph Dependents[" "]
        testkit-vitest["testkit-vitest 🟢"]
    end
    subgraph Package[" "]
        job["job 🟢"]
    end
    subgraph Dependencies[" "]
        config["config 🟢"]
        context["context 🟢🌐"]
        locator["locator 🟢"]
        lock["lock 🟢"]
        logger["logger 🟢🌐"]
        metrics["metrics 🟢"]
        schema["schema 🟢🌐"]
        trace["trace 🟢🌐"]
    end
    testkit-vitest --> job
    job --> config
    job --> context
    job --> locator
    job --> lock
    job --> logger
    job --> metrics
    job --> schema
    job --> trace
    style job fill:#BAB0AC,stroke:#BAB0AC,color:#fff
    style testkit-vitest fill:#B6992D,stroke:#B6992D,color:#fff
    style config fill:#FF9DA7,stroke:#FF9DA7,color:#fff
    style context fill:#BAB0AC,stroke:#BAB0AC,color:#fff
    style locator fill:#86BCB6,stroke:#86BCB6,color:#fff
    style lock fill:#8CD17D,stroke:#8CD17D,color:#fff
    style logger fill:#499894,stroke:#499894,color:#fff
    style metrics fill:#FFBE7D,stroke:#FFBE7D,color:#fff
    style schema fill:#76B7B2,stroke:#76B7B2,color:#fff
    style trace fill:#499894,stroke:#499894,color:#fff
    linkStyle 0 stroke:#B6992D,stroke-width:2px
    linkStyle 1 stroke:#BAB0AC,stroke-width:2px
    linkStyle 2 stroke:#BAB0AC,stroke-width:2px
    linkStyle 3 stroke:#BAB0AC,stroke-width:2px
    linkStyle 4 stroke:#BAB0AC,stroke-width:2px
    linkStyle 5 stroke:#BAB0AC,stroke-width:2px
    linkStyle 6 stroke:#BAB0AC,stroke-width:2px
    linkStyle 7 stroke:#BAB0AC,stroke-width:2px
    linkStyle 8 stroke:#BAB0AC,stroke-width:2px
```

### Locator

```mermaid
flowchart TB
    subgraph Dependents[" "]
        api-docs["api-docs 🟢"]
        asyncapi["asyncapi 🟢"]
        channels["channels 🟢🌐"]
        channels-redis["channels-redis 🟢"]
        config["config 🟢"]
        db-dynamodb["db-dynamodb 🟢"]
        db-mysql["db-mysql 🟢"]
        db-postgre["db-postgre 🟢"]
        discovery["discovery 🟢"]
        discovery-local["discovery-local 🟢"]
        events["events 🟢"]
        http["http 🟢🌐"]
        intl["intl 🟢🌐"]
        ipc["ipc 🟢"]
        job["job 🟢"]
        lock["lock 🟢"]
        logger["logger 🟢🌐"]
        mcp["mcp 🟢🌐"]
        metrics["metrics 🟢"]
        openapi["openapi 🟢🌐"]
        runtime["runtime 🟢"]
        testkit["testkit 🟢"]
        testkit-runtime["testkit-runtime 🟢"]
        testkit-vitest["testkit-vitest 🟢"]
        websocket["websocket 🟢🌐"]
    end
    subgraph Package[" "]
        locator["locator 🟢"]
    end
    subgraph Dependencies[" "]
        common["common 🟢🌐"]
    end
    api-docs --> locator
    asyncapi --> locator
    channels --> locator
    channels-redis --> locator
    config --> locator
    db-dynamodb --> locator
    db-mysql --> locator
    db-postgre --> locator
    discovery --> locator
    discovery-local --> locator
    events --> locator
    http --> locator
    intl --> locator
    ipc --> locator
    job --> locator
    lock --> locator
    logger --> locator
    mcp --> locator
    metrics --> locator
    openapi --> locator
    runtime --> locator
    testkit --> locator
    testkit-runtime --> locator
    testkit-vitest --> locator
    websocket --> locator
    locator --> common
    style locator fill:#86BCB6,stroke:#86BCB6,color:#fff
    style api-docs fill:#4E79A7,stroke:#4E79A7,color:#fff
    style asyncapi fill:#F28E2B,stroke:#F28E2B,color:#fff
    style channels fill:#76B7B2,stroke:#76B7B2,color:#fff
    style channels-redis fill:#59A14F,stroke:#59A14F,color:#fff
    style config fill:#FF9DA7,stroke:#FF9DA7,color:#fff
    style db-dynamodb fill:#8CD17D,stroke:#8CD17D,color:#fff
    style db-mysql fill:#B6992D,stroke:#B6992D,color:#fff
    style db-postgre fill:#499894,stroke:#499894,color:#fff
    style discovery fill:#D37295,stroke:#D37295,color:#fff
    style discovery-local fill:#FFBE7D,stroke:#FFBE7D,color:#fff
    style events fill:#F28E2B,stroke:#F28E2B,color:#fff
    style http fill:#EDC948,stroke:#EDC948,color:#fff
    style intl fill:#FF9DA7,stroke:#FF9DA7,color:#fff
    style ipc fill:#9C755F,stroke:#9C755F,color:#fff
    style job fill:#BAB0AC,stroke:#BAB0AC,color:#fff
    style lock fill:#8CD17D,stroke:#8CD17D,color:#fff
    style logger fill:#499894,stroke:#499894,color:#fff
    style mcp fill:#A0CBE8,stroke:#A0CBE8,color:#fff
    style metrics fill:#FFBE7D,stroke:#FFBE7D,color:#fff
    style openapi fill:#4E79A7,stroke:#4E79A7,color:#fff
    style runtime fill:#E15759,stroke:#E15759,color:#fff
    style testkit fill:#86BCB6,stroke:#86BCB6,color:#fff
    style testkit-runtime fill:#8CD17D,stroke:#8CD17D,color:#fff
    style testkit-vitest fill:#B6992D,stroke:#B6992D,color:#fff
    style websocket fill:#A0CBE8,stroke:#A0CBE8,color:#fff
    style common fill:#B07AA1,stroke:#B07AA1,color:#fff
    linkStyle 0 stroke:#4E79A7,stroke-width:2px
    linkStyle 1 stroke:#F28E2B,stroke-width:2px
    linkStyle 2 stroke:#76B7B2,stroke-width:2px
    linkStyle 3 stroke:#59A14F,stroke-width:2px
    linkStyle 4 stroke:#FF9DA7,stroke-width:2px
    linkStyle 5 stroke:#8CD17D,stroke-width:2px
    linkStyle 6 stroke:#B6992D,stroke-width:2px
    linkStyle 7 stroke:#499894,stroke-width:2px
    linkStyle 8 stroke:#D37295,stroke-width:2px
    linkStyle 9 stroke:#FFBE7D,stroke-width:2px
    linkStyle 10 stroke:#F28E2B,stroke-width:2px
    linkStyle 11 stroke:#EDC948,stroke-width:2px
    linkStyle 12 stroke:#FF9DA7,stroke-width:2px
    linkStyle 13 stroke:#9C755F,stroke-width:2px
    linkStyle 14 stroke:#BAB0AC,stroke-width:2px
    linkStyle 15 stroke:#8CD17D,stroke-width:2px
    linkStyle 16 stroke:#499894,stroke-width:2px
    linkStyle 17 stroke:#A0CBE8,stroke-width:2px
    linkStyle 18 stroke:#FFBE7D,stroke-width:2px
    linkStyle 19 stroke:#4E79A7,stroke-width:2px
    linkStyle 20 stroke:#E15759,stroke-width:2px
    linkStyle 21 stroke:#86BCB6,stroke-width:2px
    linkStyle 22 stroke:#8CD17D,stroke-width:2px
    linkStyle 23 stroke:#B6992D,stroke-width:2px
    linkStyle 24 stroke:#A0CBE8,stroke-width:2px
    linkStyle 25 stroke:#86BCB6,stroke-width:2px
```

### Lock

```mermaid
flowchart TB
    subgraph Dependents[" "]
        job["job 🟢"]
        lock-dynamodb["lock-dynamodb 🟢"]
    end
    subgraph Package[" "]
        lock["lock 🟢"]
    end
    subgraph Dependencies[" "]
        locator["locator 🟢"]
        logger["logger 🟢🌐"]
    end
    job --> lock
    lock-dynamodb --> lock
    lock --> locator
    lock --> logger
    style lock fill:#8CD17D,stroke:#8CD17D,color:#fff
    style job fill:#BAB0AC,stroke:#BAB0AC,color:#fff
    style lock-dynamodb fill:#B6992D,stroke:#B6992D,color:#fff
    style locator fill:#86BCB6,stroke:#86BCB6,color:#fff
    style logger fill:#499894,stroke:#499894,color:#fff
    linkStyle 0 stroke:#BAB0AC,stroke-width:2px
    linkStyle 1 stroke:#B6992D,stroke-width:2px
    linkStyle 2 stroke:#8CD17D,stroke-width:2px
    linkStyle 3 stroke:#8CD17D,stroke-width:2px
```

### Lock Dynamodb

```mermaid
flowchart TB
    subgraph Package[" "]
        lock-dynamodb["lock-dynamodb 🟢"]
    end
    subgraph Dependencies[" "]
        db-dynamodb["db-dynamodb 🟢"]
        lock["lock 🟢"]
        schema["schema 🟢🌐"]
    end
    lock-dynamodb --> db-dynamodb
    lock-dynamodb --> lock
    lock-dynamodb --> schema
    style lock-dynamodb fill:#B6992D,stroke:#B6992D,color:#fff
    style db-dynamodb fill:#8CD17D,stroke:#8CD17D,color:#fff
    style lock fill:#8CD17D,stroke:#8CD17D,color:#fff
    style schema fill:#76B7B2,stroke:#76B7B2,color:#fff
    linkStyle 0 stroke:#B6992D,stroke-width:2px
    linkStyle 1 stroke:#B6992D,stroke-width:2px
    linkStyle 2 stroke:#B6992D,stroke-width:2px
```

### Logger

```mermaid
flowchart TB
    subgraph Dependents[" "]
        channels["channels 🟢🌐"]
        channels-redis["channels-redis 🟢"]
        config["config 🟢"]
        db-dynamodb["db-dynamodb 🟢"]
        db-mysql["db-mysql 🟢"]
        db-postgre["db-postgre 🟢"]
        discovery-kubernetes["discovery-kubernetes 🟢"]
        discovery-local["discovery-local 🟢"]
        discovery-migration["discovery-migration 🟢"]
        discovery-static["discovery-static 🟢"]
        events["events 🟢"]
        events-aws["events-aws 🟢"]
        events-azure["events-azure 🟢"]
        events-gcp["events-gcp 🟢"]
        http["http 🟢🌐"]
        ipc["ipc 🟢"]
        job["job 🟢"]
        lock["lock 🟢"]
        logger-console["logger-console 🟢"]
        mcp["mcp 🟢🌐"]
        oauth["oauth 🟢🌐"]
        runtime["runtime 🟢"]
        service-auth["service-auth 🟢🌐"]
        service-auth-aws["service-auth-aws 🟢🌐"]
        testkit["testkit 🟢"]
        testkit-vitest["testkit-vitest 🟢"]
        websocket["websocket 🟢🌐"]
    end
    subgraph Package[" "]
        logger["logger 🟢🌐"]
    end
    subgraph Dependencies[" "]
        common["common 🟢🌐"]
        locator["locator 🟢"]
    end
    channels --> logger
    channels-redis --> logger
    config --> logger
    db-dynamodb --> logger
    db-mysql --> logger
    db-postgre --> logger
    discovery-kubernetes --> logger
    discovery-local --> logger
    discovery-migration --> logger
    discovery-static --> logger
    events --> logger
    events-aws --> logger
    events-azure --> logger
    events-gcp --> logger
    http --> logger
    ipc --> logger
    job --> logger
    lock --> logger
    logger-console --> logger
    mcp --> logger
    oauth --> logger
    runtime --> logger
    service-auth --> logger
    service-auth-aws --> logger
    testkit --> logger
    testkit-vitest --> logger
    websocket --> logger
    logger --> common
    logger --> locator
    style logger fill:#499894,stroke:#499894,color:#fff
    style channels fill:#76B7B2,stroke:#76B7B2,color:#fff
    style channels-redis fill:#59A14F,stroke:#59A14F,color:#fff
    style config fill:#FF9DA7,stroke:#FF9DA7,color:#fff
    style db-dynamodb fill:#8CD17D,stroke:#8CD17D,color:#fff
    style db-mysql fill:#B6992D,stroke:#B6992D,color:#fff
    style db-postgre fill:#499894,stroke:#499894,color:#fff
    style discovery-kubernetes fill:#A0CBE8,stroke:#A0CBE8,color:#fff
    style discovery-local fill:#FFBE7D,stroke:#FFBE7D,color:#fff
    style discovery-migration fill:#D4A6C8,stroke:#D4A6C8,color:#fff
    style discovery-static fill:#4E79A7,stroke:#4E79A7,color:#fff
    style events fill:#F28E2B,stroke:#F28E2B,color:#fff
    style events-aws fill:#E15759,stroke:#E15759,color:#fff
    style events-azure fill:#76B7B2,stroke:#76B7B2,color:#fff
    style events-gcp fill:#59A14F,stroke:#59A14F,color:#fff
    style http fill:#EDC948,stroke:#EDC948,color:#fff
    style ipc fill:#9C755F,stroke:#9C755F,color:#fff
    style job fill:#BAB0AC,stroke:#BAB0AC,color:#fff
    style lock fill:#8CD17D,stroke:#8CD17D,color:#fff
    style logger-console fill:#D37295,stroke:#D37295,color:#fff
    style mcp fill:#A0CBE8,stroke:#A0CBE8,color:#fff
    style oauth fill:#D4A6C8,stroke:#D4A6C8,color:#fff
    style runtime fill:#E15759,stroke:#E15759,color:#fff
    style service-auth fill:#B07AA1,stroke:#B07AA1,color:#fff
    style service-auth-aws fill:#FF9DA7,stroke:#FF9DA7,color:#fff
    style testkit fill:#86BCB6,stroke:#86BCB6,color:#fff
    style testkit-vitest fill:#B6992D,stroke:#B6992D,color:#fff
    style websocket fill:#A0CBE8,stroke:#A0CBE8,color:#fff
    style common fill:#B07AA1,stroke:#B07AA1,color:#fff
    style locator fill:#86BCB6,stroke:#86BCB6,color:#fff
    linkStyle 0 stroke:#76B7B2,stroke-width:2px
    linkStyle 1 stroke:#59A14F,stroke-width:2px
    linkStyle 2 stroke:#FF9DA7,stroke-width:2px
    linkStyle 3 stroke:#8CD17D,stroke-width:2px
    linkStyle 4 stroke:#B6992D,stroke-width:2px
    linkStyle 5 stroke:#499894,stroke-width:2px
    linkStyle 6 stroke:#A0CBE8,stroke-width:2px
    linkStyle 7 stroke:#FFBE7D,stroke-width:2px
    linkStyle 8 stroke:#D4A6C8,stroke-width:2px
    linkStyle 9 stroke:#4E79A7,stroke-width:2px
    linkStyle 10 stroke:#F28E2B,stroke-width:2px
    linkStyle 11 stroke:#E15759,stroke-width:2px
    linkStyle 12 stroke:#76B7B2,stroke-width:2px
    linkStyle 13 stroke:#59A14F,stroke-width:2px
    linkStyle 14 stroke:#EDC948,stroke-width:2px
    linkStyle 15 stroke:#9C755F,stroke-width:2px
    linkStyle 16 stroke:#BAB0AC,stroke-width:2px
    linkStyle 17 stroke:#8CD17D,stroke-width:2px
    linkStyle 18 stroke:#D37295,stroke-width:2px
    linkStyle 19 stroke:#A0CBE8,stroke-width:2px
    linkStyle 20 stroke:#D4A6C8,stroke-width:2px
    linkStyle 21 stroke:#E15759,stroke-width:2px
    linkStyle 22 stroke:#B07AA1,stroke-width:2px
    linkStyle 23 stroke:#FF9DA7,stroke-width:2px
    linkStyle 24 stroke:#86BCB6,stroke-width:2px
    linkStyle 25 stroke:#B6992D,stroke-width:2px
    linkStyle 26 stroke:#A0CBE8,stroke-width:2px
    linkStyle 27 stroke:#499894,stroke-width:2px
    linkStyle 28 stroke:#499894,stroke-width:2px
```

### Logger Console

```mermaid
flowchart TB
    subgraph Dependents[" "]
        discovery-local["discovery-local 🟢"]
        testkit["testkit 🟢"]
        testkit-vitest["testkit-vitest 🟢"]
    end
    subgraph Package[" "]
        logger-console["logger-console 🟢"]
    end
    subgraph Dependencies[" "]
        logger["logger 🟢🌐"]
        schema["schema 🟢🌐"]
        schema-file["schema-file 🟢🌐"]
    end
    discovery-local --> logger-console
    testkit --> logger-console
    testkit-vitest --> logger-console
    logger-console --> logger
    logger-console --> schema
    logger-console --> schema-file
    style logger-console fill:#D37295,stroke:#D37295,color:#fff
    style discovery-local fill:#FFBE7D,stroke:#FFBE7D,color:#fff
    style testkit fill:#86BCB6,stroke:#86BCB6,color:#fff
    style testkit-vitest fill:#B6992D,stroke:#B6992D,color:#fff
    style logger fill:#499894,stroke:#499894,color:#fff
    style schema fill:#76B7B2,stroke:#76B7B2,color:#fff
    style schema-file fill:#EDC948,stroke:#EDC948,color:#fff
    linkStyle 0 stroke:#FFBE7D,stroke-width:2px
    linkStyle 1 stroke:#86BCB6,stroke-width:2px
    linkStyle 2 stroke:#B6992D,stroke-width:2px
    linkStyle 3 stroke:#D37295,stroke-width:2px
    linkStyle 4 stroke:#D37295,stroke-width:2px
    linkStyle 5 stroke:#D37295,stroke-width:2px
```

### Mcp

```mermaid
flowchart TB
    subgraph Dependents[" "]
        testkit-vitest["testkit-vitest 🟢"]
    end
    subgraph Package[" "]
        mcp["mcp 🟢🌐"]
    end
    subgraph Dependencies[" "]
        context["context 🟢🌐"]
        http["http 🟢🌐"]
        locator["locator 🟢"]
        logger["logger 🟢🌐"]
        metrics["metrics 🟢"]
        openapi["openapi 🟢🌐"]
        schema["schema 🟢🌐"]
    end
    testkit-vitest --> mcp
    mcp --> context
    mcp --> http
    mcp --> locator
    mcp --> logger
    mcp --> metrics
    mcp --> openapi
    mcp --> schema
    style mcp fill:#A0CBE8,stroke:#A0CBE8,color:#fff
    style testkit-vitest fill:#B6992D,stroke:#B6992D,color:#fff
    style context fill:#BAB0AC,stroke:#BAB0AC,color:#fff
    style http fill:#EDC948,stroke:#EDC948,color:#fff
    style locator fill:#86BCB6,stroke:#86BCB6,color:#fff
    style logger fill:#499894,stroke:#499894,color:#fff
    style metrics fill:#FFBE7D,stroke:#FFBE7D,color:#fff
    style openapi fill:#4E79A7,stroke:#4E79A7,color:#fff
    style schema fill:#76B7B2,stroke:#76B7B2,color:#fff
    linkStyle 0 stroke:#B6992D,stroke-width:2px
    linkStyle 1 stroke:#A0CBE8,stroke-width:2px
    linkStyle 2 stroke:#A0CBE8,stroke-width:2px
    linkStyle 3 stroke:#A0CBE8,stroke-width:2px
    linkStyle 4 stroke:#A0CBE8,stroke-width:2px
    linkStyle 5 stroke:#A0CBE8,stroke-width:2px
    linkStyle 6 stroke:#A0CBE8,stroke-width:2px
    linkStyle 7 stroke:#A0CBE8,stroke-width:2px
```

### Metrics

```mermaid
flowchart TB
    subgraph Dependents[" "]
        channels["channels 🟢🌐"]
        events["events 🟢"]
        http["http 🟢🌐"]
        job["job 🟢"]
        mcp["mcp 🟢🌐"]
        runtime["runtime 🟢"]
        testkit-vitest["testkit-vitest 🟢"]
        websocket["websocket 🟢🌐"]
    end
    subgraph Package[" "]
        metrics["metrics 🟢"]
    end
    subgraph Dependencies[" "]
        common["common 🟢🌐"]
        locator["locator 🟢"]
    end
    channels --> metrics
    events --> metrics
    http --> metrics
    job --> metrics
    mcp --> metrics
    runtime --> metrics
    testkit-vitest --> metrics
    websocket --> metrics
    metrics --> common
    metrics --> locator
    style metrics fill:#FFBE7D,stroke:#FFBE7D,color:#fff
    style channels fill:#76B7B2,stroke:#76B7B2,color:#fff
    style events fill:#F28E2B,stroke:#F28E2B,color:#fff
    style http fill:#EDC948,stroke:#EDC948,color:#fff
    style job fill:#BAB0AC,stroke:#BAB0AC,color:#fff
    style mcp fill:#A0CBE8,stroke:#A0CBE8,color:#fff
    style runtime fill:#E15759,stroke:#E15759,color:#fff
    style testkit-vitest fill:#B6992D,stroke:#B6992D,color:#fff
    style websocket fill:#A0CBE8,stroke:#A0CBE8,color:#fff
    style common fill:#B07AA1,stroke:#B07AA1,color:#fff
    style locator fill:#86BCB6,stroke:#86BCB6,color:#fff
    linkStyle 0 stroke:#76B7B2,stroke-width:2px
    linkStyle 1 stroke:#F28E2B,stroke-width:2px
    linkStyle 2 stroke:#EDC948,stroke-width:2px
    linkStyle 3 stroke:#BAB0AC,stroke-width:2px
    linkStyle 4 stroke:#A0CBE8,stroke-width:2px
    linkStyle 5 stroke:#E15759,stroke-width:2px
    linkStyle 6 stroke:#B6992D,stroke-width:2px
    linkStyle 7 stroke:#A0CBE8,stroke-width:2px
    linkStyle 8 stroke:#FFBE7D,stroke-width:2px
    linkStyle 9 stroke:#FFBE7D,stroke-width:2px
```

### Oauth

```mermaid
flowchart TB
    subgraph Dependents[" "]
        testkit-vitest["testkit-vitest 🟢"]
    end
    subgraph Package[" "]
        oauth["oauth 🟢🌐"]
    end
    subgraph Dependencies[" "]
        auth["auth 🟢🌐"]
        context["context 🟢🌐"]
        db-dynamodb["db-dynamodb 🟢"]
        discovery["discovery 🟢"]
        http["http 🟢🌐"]
        logger["logger 🟢🌐"]
        schema["schema 🟢🌐"]
        service-auth["service-auth 🟢🌐"]
    end
    testkit-vitest --> oauth
    oauth --> auth
    oauth --> context
    oauth --> db-dynamodb
    oauth --> discovery
    oauth --> http
    oauth --> logger
    oauth --> schema
    oauth --> service-auth
    style oauth fill:#D4A6C8,stroke:#D4A6C8,color:#fff
    style testkit-vitest fill:#B6992D,stroke:#B6992D,color:#fff
    style auth fill:#E15759,stroke:#E15759,color:#fff
    style context fill:#BAB0AC,stroke:#BAB0AC,color:#fff
    style db-dynamodb fill:#8CD17D,stroke:#8CD17D,color:#fff
    style discovery fill:#D37295,stroke:#D37295,color:#fff
    style http fill:#EDC948,stroke:#EDC948,color:#fff
    style logger fill:#499894,stroke:#499894,color:#fff
    style schema fill:#76B7B2,stroke:#76B7B2,color:#fff
    style service-auth fill:#B07AA1,stroke:#B07AA1,color:#fff
    linkStyle 0 stroke:#B6992D,stroke-width:2px
    linkStyle 1 stroke:#D4A6C8,stroke-width:2px
    linkStyle 2 stroke:#D4A6C8,stroke-width:2px
    linkStyle 3 stroke:#D4A6C8,stroke-width:2px
    linkStyle 4 stroke:#D4A6C8,stroke-width:2px
    linkStyle 5 stroke:#D4A6C8,stroke-width:2px
    linkStyle 6 stroke:#D4A6C8,stroke-width:2px
    linkStyle 7 stroke:#D4A6C8,stroke-width:2px
    linkStyle 8 stroke:#D4A6C8,stroke-width:2px
```

### Openapi

```mermaid
flowchart TB
    subgraph Dependents[" "]
        asyncapi["asyncapi 🟢"]
        mcp["mcp 🟢🌐"]
    end
    subgraph Package[" "]
        openapi["openapi 🟢🌐"]
    end
    subgraph Dependencies[" "]
        context["context 🟢🌐"]
        http["http 🟢🌐"]
        locator["locator 🟢"]
        schema["schema 🟢🌐"]
    end
    asyncapi --> openapi
    mcp --> openapi
    openapi --> context
    openapi --> http
    openapi --> locator
    openapi --> schema
    style openapi fill:#4E79A7,stroke:#4E79A7,color:#fff
    style asyncapi fill:#F28E2B,stroke:#F28E2B,color:#fff
    style mcp fill:#A0CBE8,stroke:#A0CBE8,color:#fff
    style context fill:#BAB0AC,stroke:#BAB0AC,color:#fff
    style http fill:#EDC948,stroke:#EDC948,color:#fff
    style locator fill:#86BCB6,stroke:#86BCB6,color:#fff
    style schema fill:#76B7B2,stroke:#76B7B2,color:#fff
    linkStyle 0 stroke:#F28E2B,stroke-width:2px
    linkStyle 1 stroke:#A0CBE8,stroke-width:2px
    linkStyle 2 stroke:#4E79A7,stroke-width:2px
    linkStyle 3 stroke:#4E79A7,stroke-width:2px
    linkStyle 4 stroke:#4E79A7,stroke-width:2px
    linkStyle 5 stroke:#4E79A7,stroke-width:2px
```

### Plugins

```mermaid
flowchart TB
    subgraph Package[" "]
        plugins["plugins 🟢"]
    end
    style plugins fill:#F28E2B,stroke:#F28E2B,color:#fff
```

### Runtime

```mermaid
flowchart TB
    subgraph Dependents[" "]
        testkit["testkit 🟢"]
    end
    subgraph Package[" "]
        runtime["runtime 🟢"]
    end
    subgraph Dependencies[" "]
        common["common 🟢🌐"]
        context["context 🟢🌐"]
        discovery["discovery 🟢"]
        discovery-local["discovery-local 🟢"]
        locator["locator 🟢"]
        logger["logger 🟢🌐"]
        metrics["metrics 🟢"]
        trace["trace 🟢🌐"]
    end
    testkit --> runtime
    runtime --> common
    runtime --> context
    runtime --> discovery
    runtime --> discovery-local
    runtime --> locator
    runtime --> logger
    runtime --> metrics
    runtime --> trace
    style runtime fill:#E15759,stroke:#E15759,color:#fff
    style testkit fill:#86BCB6,stroke:#86BCB6,color:#fff
    style common fill:#B07AA1,stroke:#B07AA1,color:#fff
    style context fill:#BAB0AC,stroke:#BAB0AC,color:#fff
    style discovery fill:#D37295,stroke:#D37295,color:#fff
    style discovery-local fill:#FFBE7D,stroke:#FFBE7D,color:#fff
    style locator fill:#86BCB6,stroke:#86BCB6,color:#fff
    style logger fill:#499894,stroke:#499894,color:#fff
    style metrics fill:#FFBE7D,stroke:#FFBE7D,color:#fff
    style trace fill:#499894,stroke:#499894,color:#fff
    linkStyle 0 stroke:#86BCB6,stroke-width:2px
    linkStyle 1 stroke:#E15759,stroke-width:2px
    linkStyle 2 stroke:#E15759,stroke-width:2px
    linkStyle 3 stroke:#E15759,stroke-width:2px
    linkStyle 4 stroke:#E15759,stroke-width:2px
    linkStyle 5 stroke:#E15759,stroke-width:2px
    linkStyle 6 stroke:#E15759,stroke-width:2px
    linkStyle 7 stroke:#E15759,stroke-width:2px
    linkStyle 8 stroke:#E15759,stroke-width:2px
```

### Schema

```mermaid
flowchart TB
    subgraph Dependents[" "]
        api-docs["api-docs 🟢"]
        asyncapi["asyncapi 🟢"]
        auth["auth 🟢🌐"]
        channels["channels 🟢🌐"]
        channels-redis["channels-redis 🟢"]
        config["config 🟢"]
        context["context 🟢🌐"]
        db-dynamodb["db-dynamodb 🟢"]
        db-mysql["db-mysql 🟢"]
        db-postgre["db-postgre 🟢"]
        discovery-local["discovery-local 🟢"]
        events["events 🟢"]
        events-aws["events-aws 🟢"]
        events-azure["events-azure 🟢"]
        events-gcp["events-gcp 🟢"]
        http["http 🟢🌐"]
        http-file["http-file 🟢🌐"]
        intl["intl 🟢🌐"]
        ipc["ipc 🟢"]
        job["job 🟢"]
        lock-dynamodb["lock-dynamodb 🟢"]
        logger-console["logger-console 🟢"]
        mcp["mcp 🟢🌐"]
        oauth["oauth 🟢🌐"]
        openapi["openapi 🟢🌐"]
        schema-benchmark["schema-benchmark 🟢"]
        schema-file["schema-file 🟢🌐"]
        service-auth["service-auth 🟢🌐"]
        service-auth-aws["service-auth-aws 🟢🌐"]
        sql["sql 🟢"]
        testkit["testkit 🟢"]
        trace["trace 🟢🌐"]
        trace-http["trace-http 🟢"]
        websocket["websocket 🟢🌐"]
    end
    subgraph Package[" "]
        schema["schema 🟢🌐"]
    end
    api-docs --> schema
    asyncapi --> schema
    auth --> schema
    channels --> schema
    channels-redis --> schema
    config --> schema
    context --> schema
    db-dynamodb --> schema
    db-mysql --> schema
    db-postgre --> schema
    discovery-local --> schema
    events --> schema
    events-aws --> schema
    events-azure --> schema
    events-gcp --> schema
    http --> schema
    http-file --> schema
    intl --> schema
    ipc --> schema
    job --> schema
    lock-dynamodb --> schema
    logger-console --> schema
    mcp --> schema
    oauth --> schema
    openapi --> schema
    schema-benchmark --> schema
    schema-file --> schema
    service-auth --> schema
    service-auth-aws --> schema
    sql --> schema
    testkit --> schema
    trace --> schema
    trace-http --> schema
    websocket --> schema
    style schema fill:#76B7B2,stroke:#76B7B2,color:#fff
    style api-docs fill:#4E79A7,stroke:#4E79A7,color:#fff
    style asyncapi fill:#F28E2B,stroke:#F28E2B,color:#fff
    style auth fill:#E15759,stroke:#E15759,color:#fff
    style channels fill:#76B7B2,stroke:#76B7B2,color:#fff
    style channels-redis fill:#59A14F,stroke:#59A14F,color:#fff
    style config fill:#FF9DA7,stroke:#FF9DA7,color:#fff
    style context fill:#BAB0AC,stroke:#BAB0AC,color:#fff
    style db-dynamodb fill:#8CD17D,stroke:#8CD17D,color:#fff
    style db-mysql fill:#B6992D,stroke:#B6992D,color:#fff
    style db-postgre fill:#499894,stroke:#499894,color:#fff
    style discovery-local fill:#FFBE7D,stroke:#FFBE7D,color:#fff
    style events fill:#F28E2B,stroke:#F28E2B,color:#fff
    style events-aws fill:#E15759,stroke:#E15759,color:#fff
    style events-azure fill:#76B7B2,stroke:#76B7B2,color:#fff
    style events-gcp fill:#59A14F,stroke:#59A14F,color:#fff
    style http fill:#EDC948,stroke:#EDC948,color:#fff
    style http-file fill:#B07AA1,stroke:#B07AA1,color:#fff
    style intl fill:#FF9DA7,stroke:#FF9DA7,color:#fff
    style ipc fill:#9C755F,stroke:#9C755F,color:#fff
    style job fill:#BAB0AC,stroke:#BAB0AC,color:#fff
    style lock-dynamodb fill:#B6992D,stroke:#B6992D,color:#fff
    style logger-console fill:#D37295,stroke:#D37295,color:#fff
    style mcp fill:#A0CBE8,stroke:#A0CBE8,color:#fff
    style oauth fill:#D4A6C8,stroke:#D4A6C8,color:#fff
    style openapi fill:#4E79A7,stroke:#4E79A7,color:#fff
    style schema-benchmark fill:#59A14F,stroke:#59A14F,color:#fff
    style schema-file fill:#EDC948,stroke:#EDC948,color:#fff
    style service-auth fill:#B07AA1,stroke:#B07AA1,color:#fff
    style service-auth-aws fill:#FF9DA7,stroke:#FF9DA7,color:#fff
    style sql fill:#9C755F,stroke:#9C755F,color:#fff
    style testkit fill:#86BCB6,stroke:#86BCB6,color:#fff
    style trace fill:#499894,stroke:#499894,color:#fff
    style trace-http fill:#D37295,stroke:#D37295,color:#fff
    style websocket fill:#A0CBE8,stroke:#A0CBE8,color:#fff
    linkStyle 0 stroke:#4E79A7,stroke-width:2px
    linkStyle 1 stroke:#F28E2B,stroke-width:2px
    linkStyle 2 stroke:#E15759,stroke-width:2px
    linkStyle 3 stroke:#76B7B2,stroke-width:2px
    linkStyle 4 stroke:#59A14F,stroke-width:2px
    linkStyle 5 stroke:#FF9DA7,stroke-width:2px
    linkStyle 6 stroke:#BAB0AC,stroke-width:2px
    linkStyle 7 stroke:#8CD17D,stroke-width:2px
    linkStyle 8 stroke:#B6992D,stroke-width:2px
    linkStyle 9 stroke:#499894,stroke-width:2px
    linkStyle 10 stroke:#FFBE7D,stroke-width:2px
    linkStyle 11 stroke:#F28E2B,stroke-width:2px
    linkStyle 12 stroke:#E15759,stroke-width:2px
    linkStyle 13 stroke:#76B7B2,stroke-width:2px
    linkStyle 14 stroke:#59A14F,stroke-width:2px
    linkStyle 15 stroke:#EDC948,stroke-width:2px
    linkStyle 16 stroke:#B07AA1,stroke-width:2px
    linkStyle 17 stroke:#FF9DA7,stroke-width:2px
    linkStyle 18 stroke:#9C755F,stroke-width:2px
    linkStyle 19 stroke:#BAB0AC,stroke-width:2px
    linkStyle 20 stroke:#B6992D,stroke-width:2px
    linkStyle 21 stroke:#D37295,stroke-width:2px
    linkStyle 22 stroke:#A0CBE8,stroke-width:2px
    linkStyle 23 stroke:#D4A6C8,stroke-width:2px
    linkStyle 24 stroke:#4E79A7,stroke-width:2px
    linkStyle 25 stroke:#59A14F,stroke-width:2px
    linkStyle 26 stroke:#EDC948,stroke-width:2px
    linkStyle 27 stroke:#B07AA1,stroke-width:2px
    linkStyle 28 stroke:#FF9DA7,stroke-width:2px
    linkStyle 29 stroke:#9C755F,stroke-width:2px
    linkStyle 30 stroke:#86BCB6,stroke-width:2px
    linkStyle 31 stroke:#499894,stroke-width:2px
    linkStyle 32 stroke:#D37295,stroke-width:2px
    linkStyle 33 stroke:#A0CBE8,stroke-width:2px
```

### Schema Benchmark

```mermaid
flowchart TB
    subgraph Package[" "]
        schema-benchmark["schema-benchmark 🟢"]
    end
    subgraph Dependencies[" "]
        common["common 🟢🌐"]
        schema["schema 🟢🌐"]
    end
    schema-benchmark --> common
    schema-benchmark --> schema
    style schema-benchmark fill:#59A14F,stroke:#59A14F,color:#fff
    style common fill:#B07AA1,stroke:#B07AA1,color:#fff
    style schema fill:#76B7B2,stroke:#76B7B2,color:#fff
    linkStyle 0 stroke:#59A14F,stroke-width:2px
    linkStyle 1 stroke:#59A14F,stroke-width:2px
```

### Schema File

```mermaid
flowchart TB
    subgraph Dependents[" "]
        logger-console["logger-console 🟢"]
        testkit-vitest["testkit-vitest 🟢"]
    end
    subgraph Package[" "]
        schema-file["schema-file 🟢🌐"]
    end
    subgraph Dependencies[" "]
        schema["schema 🟢🌐"]
    end
    logger-console --> schema-file
    testkit-vitest --> schema-file
    schema-file --> schema
    style schema-file fill:#EDC948,stroke:#EDC948,color:#fff
    style logger-console fill:#D37295,stroke:#D37295,color:#fff
    style testkit-vitest fill:#B6992D,stroke:#B6992D,color:#fff
    style schema fill:#76B7B2,stroke:#76B7B2,color:#fff
    linkStyle 0 stroke:#D37295,stroke-width:2px
    linkStyle 1 stroke:#B6992D,stroke-width:2px
    linkStyle 2 stroke:#EDC948,stroke-width:2px
```

### Service Auth

```mermaid
flowchart TB
    subgraph Dependents[" "]
        oauth["oauth 🟢🌐"]
    end
    subgraph Package[" "]
        service-auth["service-auth 🟢🌐"]
    end
    subgraph Dependencies[" "]
        config["config 🟢"]
        context["context 🟢🌐"]
        http["http 🟢🌐"]
        logger["logger 🟢🌐"]
        schema["schema 🟢🌐"]
    end
    oauth --> service-auth
    service-auth --> config
    service-auth --> context
    service-auth --> http
    service-auth --> logger
    service-auth --> schema
    style service-auth fill:#B07AA1,stroke:#B07AA1,color:#fff
    style oauth fill:#D4A6C8,stroke:#D4A6C8,color:#fff
    style config fill:#FF9DA7,stroke:#FF9DA7,color:#fff
    style context fill:#BAB0AC,stroke:#BAB0AC,color:#fff
    style http fill:#EDC948,stroke:#EDC948,color:#fff
    style logger fill:#499894,stroke:#499894,color:#fff
    style schema fill:#76B7B2,stroke:#76B7B2,color:#fff
    linkStyle 0 stroke:#D4A6C8,stroke-width:2px
    linkStyle 1 stroke:#B07AA1,stroke-width:2px
    linkStyle 2 stroke:#B07AA1,stroke-width:2px
    linkStyle 3 stroke:#B07AA1,stroke-width:2px
    linkStyle 4 stroke:#B07AA1,stroke-width:2px
    linkStyle 5 stroke:#B07AA1,stroke-width:2px
```

### Service Auth Aws

```mermaid
flowchart TB
    subgraph Package[" "]
        service-auth-aws["service-auth-aws 🟢🌐"]
    end
    subgraph Dependencies[" "]
        config["config 🟢"]
        context["context 🟢🌐"]
        http["http 🟢🌐"]
        logger["logger 🟢🌐"]
        schema["schema 🟢🌐"]
    end
    service-auth-aws --> config
    service-auth-aws --> context
    service-auth-aws --> http
    service-auth-aws --> logger
    service-auth-aws --> schema
    style service-auth-aws fill:#FF9DA7,stroke:#FF9DA7,color:#fff
    style config fill:#FF9DA7,stroke:#FF9DA7,color:#fff
    style context fill:#BAB0AC,stroke:#BAB0AC,color:#fff
    style http fill:#EDC948,stroke:#EDC948,color:#fff
    style logger fill:#499894,stroke:#499894,color:#fff
    style schema fill:#76B7B2,stroke:#76B7B2,color:#fff
    linkStyle 0 stroke:#FF9DA7,stroke-width:2px
    linkStyle 1 stroke:#FF9DA7,stroke-width:2px
    linkStyle 2 stroke:#FF9DA7,stroke-width:2px
    linkStyle 3 stroke:#FF9DA7,stroke-width:2px
    linkStyle 4 stroke:#FF9DA7,stroke-width:2px
```

### Sql

```mermaid
flowchart TB
    subgraph Package[" "]
        sql["sql 🟢"]
    end
    subgraph Dependencies[" "]
        common["common 🟢🌐"]
        schema["schema 🟢🌐"]
    end
    sql --> common
    sql --> schema
    style sql fill:#9C755F,stroke:#9C755F,color:#fff
    style common fill:#B07AA1,stroke:#B07AA1,color:#fff
    style schema fill:#76B7B2,stroke:#76B7B2,color:#fff
    linkStyle 0 stroke:#9C755F,stroke-width:2px
    linkStyle 1 stroke:#9C755F,stroke-width:2px
```

### Struct

```mermaid
flowchart TB
    subgraph Package[" "]
        struct["struct 🟢"]
    end
    style struct fill:#BAB0AC,stroke:#BAB0AC,color:#fff
```

### Testkit

```mermaid
flowchart TB
    subgraph Dependents[" "]
        testkit-vitest["testkit-vitest 🟢"]
    end
    subgraph Package[" "]
        testkit["testkit 🟢"]
    end
    subgraph Dependencies[" "]
        common["common 🟢🌐"]
        context["context 🟢🌐"]
        ipc["ipc 🟢"]
        locator["locator 🟢"]
        logger["logger 🟢🌐"]
        logger-console["logger-console 🟢"]
        runtime["runtime 🟢"]
        schema["schema 🟢🌐"]
        testkit-runtime["testkit-runtime 🟢"]
        trace["trace 🟢🌐"]
    end
    testkit-vitest --> testkit
    testkit --> common
    testkit --> context
    testkit --> ipc
    testkit --> locator
    testkit --> logger
    testkit --> logger-console
    testkit --> runtime
    testkit --> schema
    testkit --> testkit-runtime
    testkit --> trace
    style testkit fill:#86BCB6,stroke:#86BCB6,color:#fff
    style testkit-vitest fill:#B6992D,stroke:#B6992D,color:#fff
    style common fill:#B07AA1,stroke:#B07AA1,color:#fff
    style context fill:#BAB0AC,stroke:#BAB0AC,color:#fff
    style ipc fill:#9C755F,stroke:#9C755F,color:#fff
    style locator fill:#86BCB6,stroke:#86BCB6,color:#fff
    style logger fill:#499894,stroke:#499894,color:#fff
    style logger-console fill:#D37295,stroke:#D37295,color:#fff
    style runtime fill:#E15759,stroke:#E15759,color:#fff
    style schema fill:#76B7B2,stroke:#76B7B2,color:#fff
    style testkit-runtime fill:#8CD17D,stroke:#8CD17D,color:#fff
    style trace fill:#499894,stroke:#499894,color:#fff
    linkStyle 0 stroke:#B6992D,stroke-width:2px
    linkStyle 1 stroke:#86BCB6,stroke-width:2px
    linkStyle 2 stroke:#86BCB6,stroke-width:2px
    linkStyle 3 stroke:#86BCB6,stroke-width:2px
    linkStyle 4 stroke:#86BCB6,stroke-width:2px
    linkStyle 5 stroke:#86BCB6,stroke-width:2px
    linkStyle 6 stroke:#86BCB6,stroke-width:2px
    linkStyle 7 stroke:#86BCB6,stroke-width:2px
    linkStyle 8 stroke:#86BCB6,stroke-width:2px
    linkStyle 9 stroke:#86BCB6,stroke-width:2px
    linkStyle 10 stroke:#86BCB6,stroke-width:2px
```

### Testkit Runtime

```mermaid
flowchart TB
    subgraph Dependents[" "]
        testkit["testkit 🟢"]
    end
    subgraph Package[" "]
        testkit-runtime["testkit-runtime 🟢"]
    end
    subgraph Dependencies[" "]
        locator["locator 🟢"]
    end
    testkit --> testkit-runtime
    testkit-runtime --> locator
    style testkit-runtime fill:#8CD17D,stroke:#8CD17D,color:#fff
    style testkit fill:#86BCB6,stroke:#86BCB6,color:#fff
    style locator fill:#86BCB6,stroke:#86BCB6,color:#fff
    linkStyle 0 stroke:#86BCB6,stroke-width:2px
    linkStyle 1 stroke:#8CD17D,stroke-width:2px
```

### Testkit Vitest

```mermaid
flowchart TB
    subgraph Package[" "]
        testkit-vitest["testkit-vitest 🟢"]
    end
    subgraph Dependencies[" "]
        channels["channels 🟢🌐"]
        common["common 🟢🌐"]
        config["config 🟢"]
        db-dynamodb["db-dynamodb 🟢"]
        db-mysql["db-mysql 🟢"]
        db-postgre["db-postgre 🟢"]
        discovery["discovery 🟢"]
        discovery-local["discovery-local 🟢"]
        http["http 🟢🌐"]
        ipc["ipc 🟢"]
        job["job 🟢"]
        locator["locator 🟢"]
        logger["logger 🟢🌐"]
        logger-console["logger-console 🟢"]
        mcp["mcp 🟢🌐"]
        metrics["metrics 🟢"]
        oauth["oauth 🟢🌐"]
        schema-file["schema-file 🟢🌐"]
        testkit["testkit 🟢"]
        websocket["websocket 🟢🌐"]
    end
    testkit-vitest --> channels
    testkit-vitest --> common
    testkit-vitest --> config
    testkit-vitest --> db-dynamodb
    testkit-vitest --> db-mysql
    testkit-vitest --> db-postgre
    testkit-vitest --> discovery
    testkit-vitest --> discovery-local
    testkit-vitest --> http
    testkit-vitest --> ipc
    testkit-vitest --> job
    testkit-vitest --> locator
    testkit-vitest --> logger
    testkit-vitest --> logger-console
    testkit-vitest --> mcp
    testkit-vitest --> metrics
    testkit-vitest --> oauth
    testkit-vitest --> schema-file
    testkit-vitest --> testkit
    testkit-vitest --> websocket
    style testkit-vitest fill:#B6992D,stroke:#B6992D,color:#fff
    style channels fill:#76B7B2,stroke:#76B7B2,color:#fff
    style common fill:#B07AA1,stroke:#B07AA1,color:#fff
    style config fill:#FF9DA7,stroke:#FF9DA7,color:#fff
    style db-dynamodb fill:#8CD17D,stroke:#8CD17D,color:#fff
    style db-mysql fill:#B6992D,stroke:#B6992D,color:#fff
    style db-postgre fill:#499894,stroke:#499894,color:#fff
    style discovery fill:#D37295,stroke:#D37295,color:#fff
    style discovery-local fill:#FFBE7D,stroke:#FFBE7D,color:#fff
    style http fill:#EDC948,stroke:#EDC948,color:#fff
    style ipc fill:#9C755F,stroke:#9C755F,color:#fff
    style job fill:#BAB0AC,stroke:#BAB0AC,color:#fff
    style locator fill:#86BCB6,stroke:#86BCB6,color:#fff
    style logger fill:#499894,stroke:#499894,color:#fff
    style logger-console fill:#D37295,stroke:#D37295,color:#fff
    style mcp fill:#A0CBE8,stroke:#A0CBE8,color:#fff
    style metrics fill:#FFBE7D,stroke:#FFBE7D,color:#fff
    style oauth fill:#D4A6C8,stroke:#D4A6C8,color:#fff
    style schema-file fill:#EDC948,stroke:#EDC948,color:#fff
    style testkit fill:#86BCB6,stroke:#86BCB6,color:#fff
    style websocket fill:#A0CBE8,stroke:#A0CBE8,color:#fff
    linkStyle 0 stroke:#B6992D,stroke-width:2px
    linkStyle 1 stroke:#B6992D,stroke-width:2px
    linkStyle 2 stroke:#B6992D,stroke-width:2px
    linkStyle 3 stroke:#B6992D,stroke-width:2px
    linkStyle 4 stroke:#B6992D,stroke-width:2px
    linkStyle 5 stroke:#B6992D,stroke-width:2px
    linkStyle 6 stroke:#B6992D,stroke-width:2px
    linkStyle 7 stroke:#B6992D,stroke-width:2px
    linkStyle 8 stroke:#B6992D,stroke-width:2px
    linkStyle 9 stroke:#B6992D,stroke-width:2px
    linkStyle 10 stroke:#B6992D,stroke-width:2px
    linkStyle 11 stroke:#B6992D,stroke-width:2px
    linkStyle 12 stroke:#B6992D,stroke-width:2px
    linkStyle 13 stroke:#B6992D,stroke-width:2px
    linkStyle 14 stroke:#B6992D,stroke-width:2px
    linkStyle 15 stroke:#B6992D,stroke-width:2px
    linkStyle 16 stroke:#B6992D,stroke-width:2px
    linkStyle 17 stroke:#B6992D,stroke-width:2px
    linkStyle 18 stroke:#B6992D,stroke-width:2px
    linkStyle 19 stroke:#B6992D,stroke-width:2px
```

### Trace

```mermaid
flowchart TB
    subgraph Dependents[" "]
        events["events 🟢"]
        http["http 🟢🌐"]
        ipc["ipc 🟢"]
        job["job 🟢"]
        runtime["runtime 🟢"]
        testkit["testkit 🟢"]
        trace-http["trace-http 🟢"]
        websocket["websocket 🟢🌐"]
    end
    subgraph Package[" "]
        trace["trace 🟢🌐"]
    end
    subgraph Dependencies[" "]
        context["context 🟢🌐"]
        schema["schema 🟢🌐"]
    end
    events --> trace
    http --> trace
    ipc --> trace
    job --> trace
    runtime --> trace
    testkit --> trace
    trace-http --> trace
    websocket --> trace
    trace --> context
    trace --> schema
    style trace fill:#499894,stroke:#499894,color:#fff
    style events fill:#F28E2B,stroke:#F28E2B,color:#fff
    style http fill:#EDC948,stroke:#EDC948,color:#fff
    style ipc fill:#9C755F,stroke:#9C755F,color:#fff
    style job fill:#BAB0AC,stroke:#BAB0AC,color:#fff
    style runtime fill:#E15759,stroke:#E15759,color:#fff
    style testkit fill:#86BCB6,stroke:#86BCB6,color:#fff
    style trace-http fill:#D37295,stroke:#D37295,color:#fff
    style websocket fill:#A0CBE8,stroke:#A0CBE8,color:#fff
    style context fill:#BAB0AC,stroke:#BAB0AC,color:#fff
    style schema fill:#76B7B2,stroke:#76B7B2,color:#fff
    linkStyle 0 stroke:#F28E2B,stroke-width:2px
    linkStyle 1 stroke:#EDC948,stroke-width:2px
    linkStyle 2 stroke:#9C755F,stroke-width:2px
    linkStyle 3 stroke:#BAB0AC,stroke-width:2px
    linkStyle 4 stroke:#E15759,stroke-width:2px
    linkStyle 5 stroke:#86BCB6,stroke-width:2px
    linkStyle 6 stroke:#D37295,stroke-width:2px
    linkStyle 7 stroke:#A0CBE8,stroke-width:2px
    linkStyle 8 stroke:#499894,stroke-width:2px
    linkStyle 9 stroke:#499894,stroke-width:2px
```

### Trace Http

```mermaid
flowchart TB
    subgraph Package[" "]
        trace-http["trace-http 🟢"]
    end
    subgraph Dependencies[" "]
        context["context 🟢🌐"]
        schema["schema 🟢🌐"]
        trace["trace 🟢🌐"]
    end
    trace-http --> context
    trace-http --> schema
    trace-http --> trace
    style trace-http fill:#D37295,stroke:#D37295,color:#fff
    style context fill:#BAB0AC,stroke:#BAB0AC,color:#fff
    style schema fill:#76B7B2,stroke:#76B7B2,color:#fff
    style trace fill:#499894,stroke:#499894,color:#fff
    linkStyle 0 stroke:#D37295,stroke-width:2px
    linkStyle 1 stroke:#D37295,stroke-width:2px
    linkStyle 2 stroke:#D37295,stroke-width:2px
```

### Websocket

```mermaid
flowchart TB
    subgraph Dependents[" "]
        api-docs["api-docs 🟢"]
        asyncapi["asyncapi 🟢"]
        channels["channels 🟢🌐"]
        testkit-vitest["testkit-vitest 🟢"]
    end
    subgraph Package[" "]
        websocket["websocket 🟢🌐"]
    end
    subgraph Dependencies[" "]
        common["common 🟢🌐"]
        context["context 🟢🌐"]
        discovery["discovery 🟢"]
        http["http 🟢🌐"]
        locator["locator 🟢"]
        logger["logger 🟢🌐"]
        metrics["metrics 🟢"]
        schema["schema 🟢🌐"]
        trace["trace 🟢🌐"]
    end
    api-docs --> websocket
    asyncapi --> websocket
    channels --> websocket
    testkit-vitest --> websocket
    websocket --> common
    websocket --> context
    websocket --> discovery
    websocket --> http
    websocket --> locator
    websocket --> logger
    websocket --> metrics
    websocket --> schema
    websocket --> trace
    style websocket fill:#A0CBE8,stroke:#A0CBE8,color:#fff
    style api-docs fill:#4E79A7,stroke:#4E79A7,color:#fff
    style asyncapi fill:#F28E2B,stroke:#F28E2B,color:#fff
    style channels fill:#76B7B2,stroke:#76B7B2,color:#fff
    style testkit-vitest fill:#B6992D,stroke:#B6992D,color:#fff
    style common fill:#B07AA1,stroke:#B07AA1,color:#fff
    style context fill:#BAB0AC,stroke:#BAB0AC,color:#fff
    style discovery fill:#D37295,stroke:#D37295,color:#fff
    style http fill:#EDC948,stroke:#EDC948,color:#fff
    style locator fill:#86BCB6,stroke:#86BCB6,color:#fff
    style logger fill:#499894,stroke:#499894,color:#fff
    style metrics fill:#FFBE7D,stroke:#FFBE7D,color:#fff
    style schema fill:#76B7B2,stroke:#76B7B2,color:#fff
    style trace fill:#499894,stroke:#499894,color:#fff
    linkStyle 0 stroke:#4E79A7,stroke-width:2px
    linkStyle 1 stroke:#F28E2B,stroke-width:2px
    linkStyle 2 stroke:#76B7B2,stroke-width:2px
    linkStyle 3 stroke:#B6992D,stroke-width:2px
    linkStyle 4 stroke:#A0CBE8,stroke-width:2px
    linkStyle 5 stroke:#A0CBE8,stroke-width:2px
    linkStyle 6 stroke:#A0CBE8,stroke-width:2px
    linkStyle 7 stroke:#A0CBE8,stroke-width:2px
    linkStyle 8 stroke:#A0CBE8,stroke-width:2px
    linkStyle 9 stroke:#A0CBE8,stroke-width:2px
    linkStyle 10 stroke:#A0CBE8,stroke-width:2px
    linkStyle 11 stroke:#A0CBE8,stroke-width:2px
    linkStyle 12 stroke:#A0CBE8,stroke-width:2px
```
