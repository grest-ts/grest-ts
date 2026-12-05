import {definePackage} from "#scripts/packager/definePackage";

definePackage({
    name: "@grest-ts/channels",
    description: "Typed, keyed server-to-browser push across instances: subscribe to a channel key, get a snapshot, then updates",
    publishToNpm: true,
    keywords: ["websocket", "realtime", "channels", "pubsub", "push"],
    targets: {node: true, browser: true},
    hasTests: true,
    extendsTestKit: true,
    customExports: {
        "./react": "./src/react/index.ts",
    },
    peerDependencies: {
        "react": "^19",
    },
})
