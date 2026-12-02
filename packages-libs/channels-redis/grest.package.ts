import {definePackage} from "#scripts/packager/definePackage";

definePackage({
    name: "@grest-ts/channels-redis",
    description: "Redis/Valkey bus for @grest-ts/channels: shares what is published between socket-server instances",
    publishToNpm: true,
    keywords: ["redis", "valkey", "pubsub", "channels", "websocket"],
    targets: {node: true},
    hasTests: true,
    dependencies: {
        "cluster-key-slot": "^1.1.2",
    },
    peerDependencies: {
        "iovalkey": "^0.4.0",
    },
    devDependencies: {
        "iovalkey": "^0.4.0",
    },
})
