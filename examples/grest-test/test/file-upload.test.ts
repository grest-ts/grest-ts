import http from "node:http";
import {callOn, GG_TEST_RUNNER, GGTest} from "@grest-ts/testkit";
import {PAYLOAD_TOO_LARGE, VALIDATION_ERROR, SERVER_ERROR} from "@grest-ts/schema";
import {FileUploadTestApi} from "../src/api/FileUploadTestApi";
import {MainRuntime} from "../src/main";
import {GGTestFile} from "@grest-ts/schema-file/testkit";
import type {GGFile} from "@grest-ts/schema-file";

describe("File upload tests", async () => {

    GGTest.startInline(MainRuntime);

    const api = callOn(FileUploadTestApi);

    // -------------------------------------------------
    // Basic file upload tests
    // -------------------------------------------------

    test('upload text file returns correct metadata', async () => {
        const file = GGTestFile.fromString('Hello, World!', 'hello.txt', 'text/plain');

        await api
            .uploadFile({file, description: 'A greeting'})
            .toMatchObject({
                fileName: 'hello.txt',
                mimeType: 'text/plain',
                size: 13,
                contentPreview: 'Hello, World!',
                description: 'A greeting'
            });
    });

    test('upload JSON file returns JSON content preview', async () => {
        const data = {name: 'Test', value: 123};
        const file = GGTestFile.json(data, 'config.json');

        const result = await api.uploadFile({file});

        expect(result.fileName).toBe('config.json');
        expect(result.mimeType).toBe('application/json');
        expect(result.contentPreview).toContain('"name"');
        expect(result.contentPreview).toContain('"Test"');
    });

    test('upload binary file returns [binary] preview', async () => {
        const file = GGTestFile.png1x1('image.png');

        const result = await api.uploadFile({file});

        expect(result.fileName).toBe('image.png');
        expect(result.mimeType).toBe('image/png');
        expect(result.contentPreview).toBe('[binary]');
    });

    test('upload CSV file works correctly', async () => {
        const file = GGTestFile.csv([
            ['Name', 'Age', 'City'],
            ['Alice', '30', 'New York'],
            ['Bob', '25', 'Los Angeles']
        ], 'users.csv');

        const result = await api.uploadFile({file});

        expect(result.fileName).toBe('users.csv');
        expect(result.mimeType).toBe('text/csv');
        expect(result.contentPreview).toContain('Name,Age,City');
    });

    // -------------------------------------------------
    // Multiple files + metadata tests
    // -------------------------------------------------

    test('upload multiple files with metadata', async () => {
        const files = [
            GGTestFile.fromString('File 1 content', 'file1.txt'),
            GGTestFile.fromString('File 2 content', 'file2.txt'),
            GGTestFile.png1x1('image.png')
        ];

        const result = await api.uploadMultiple({
            files,
            metadata: {
                tags: ['test', 'upload'],
                category: 'documents'
            }
        });

        expect(result.uploadedFiles).toHaveLength(3);
        expect(result.uploadedFiles[0].fileName).toBe('file1.txt');
        expect(result.uploadedFiles[1].fileName).toBe('file2.txt');
        expect(result.uploadedFiles[2].fileName).toBe('image.png');
        expect(result.metadata.tags).toEqual(['test', 'upload']);
        expect(result.metadata.category).toBe('documents');
    });

    // -------------------------------------------------
    // Image upload with constraints
    // -------------------------------------------------

    test('upload valid PNG image succeeds', async () => {
        const image = GGTestFile.png1x1('avatar.png');

        const result = await api.uploadImage({image});

        expect(result.fileName).toBe('avatar.png');
        expect(result.mimeType).toBe('image/png');
    });

    test('upload valid JPEG image succeeds', async () => {
        const image = GGTestFile.jpeg1x1('photo.jpg');

        const result = await api.uploadImage({image});

        expect(result.fileName).toBe('photo.jpg');
        expect(result.mimeType).toBe('image/jpeg');
    });

    test('upload non-image file fails validation', async () => {
        const textFile = GGTestFile.fromString('Not an image', 'document.txt', 'text/plain');

        await api
            .uploadImage({image: textFile})
            .toBeError(VALIDATION_ERROR);
    });

    test('upload oversized image fails validation', async () => {
        // Create a 6MB "image" (exceeds 5MB limit)
        const largeImage = GGTestFile.random(6 * 1024 * 1024, 'large.png', 'image/png');

        await api
            .uploadImage({image: largeImage})
            .toBeError(VALIDATION_ERROR);
    }, 10_000); // 6MB upload can exceed the 5s default under full-suite parallel load

    test('an octet-stream part with no filename is still a file', async () => {
        const {status, body} = await postMultipartStream("/api/file-upload-test/upload", 5);
        expect(status).toBe(200);
        expect(JSON.parse(body)).toMatchObject({success: true, data: {fileName: 'file', size: 5}});
    });

    test('upload past the route\'s maxBodyBytes is refused as too large', async () => {
        const largeImage = GGTestFile.random(9 * 1024 * 1024, 'large.png', 'image/png');

        await api
            .uploadImage({image: largeImage})
            .toBeError(PAYLOAD_TOO_LARGE)
            .withContext({displayMessage: `Upload exceeds the limit of ${8 * 1024 * 1024} bytes`});
    }, 10_000);

    test('JSON fields past busboy\'s 1 MiB default field size arrive whole', async () => {
        const description = 'd'.repeat(1024 * 1024 + 100);

        await api
            .uploadFile({file: GGTestFile.fromString('x', 'x.txt'), description})
            .toMatchObject({fileName: 'x.txt', description});
    });

    test('upload past the default cap is refused without being held in memory', async () => {
        const size = 200 * 1024 * 1024;
        const before = process.memoryUsage().arrayBuffers;
        let peak = before;
        const sampler = setInterval(() => { peak = Math.max(peak, process.memoryUsage().arrayBuffers) }, 10);
        try {
            expect((await postMultipartStream("/api/file-upload-test/upload", size)).status).toBe(413);
        } finally {
            clearInterval(sampler);
        }
        // Held whole, the upload took several copies of itself; capped, about the 50 MiB cap.
        expect(peak - before).toBeLessThan(size);
    }, 30_000);

    test.each([
        ["a body that isn't multipart", "application/json", "{}", "Upload body is not multipart/form-data"],
        ["broken multipart framing", "multipart/form-data; boundary=b", "--b\r\nContent-Disposition: form-data; name=\"file\"", "Upload body is not valid multipart/form-data"],
        ["a __json part that isn't JSON", "multipart/form-data; boundary=b", "--b\r\nContent-Disposition: form-data; name=\"__json\"\r\n\r\n{bad\r\n--b--\r\n", "Upload's __json part is not valid JSON"],
    ])('%s is refused as VALIDATION_ERROR', async (_, contentType, body, displayMessage) => {
        const url = new URL("/api/file-upload-test/upload", GG_TEST_RUNNER.get().discoveryServer.getRoutingUrl("FileUploadTestApi"));
        const res = await fetch(url, {method: "POST", headers: {"Content-Type": contentType}, body});
        expect(res.status).toBe(422);
        expect(await res.json()).toMatchObject({type: "VALIDATION_ERROR", context: {displayMessage}});
    });

    // -------------------------------------------------
    // File nested inside a discriminated union
    // -------------------------------------------------

    test('upload file via union variant round-trips multipart', async () => {
        const file = GGTestFile.fromString('union-file payload', 'cred.json', 'application/json');

        const result = await api.uploadViaUnion({secret: {via: 'file', file}});

        expect(result.via).toBe('file');
        expect(result.contentPreview).toBe('union-file payload');
    });

    test('upload text via the other union variant still works', async () => {
        const result = await api.uploadViaUnion({secret: {via: 'text', text: 'plain-secret'}});

        expect(result.via).toBe('text');
        expect(result.contentPreview).toBe('plain-secret');
    });

    // -------------------------------------------------
    // Edge cases
    // -------------------------------------------------

    test('upload empty file succeeds', async () => {
        const emptyFile = GGTestFile.fromBuffer(new Uint8Array(0), 'empty.txt', 'text/plain');

        const result = await api.uploadFile({file: emptyFile});

        expect(result.fileName).toBe('empty.txt');
        expect(result.size).toBe(0);
    });

    test('upload file without description', async () => {
        const file = GGTestFile.fromString('Content', 'test.txt');

        const result = await api.uploadFile({file});

        expect(result.fileName).toBe('test.txt');
        expect(result.description).toBeUndefined();
    });

    test('upload large text file truncates preview', async () => {
        const longContent = 'A'.repeat(200);
        const file = GGTestFile.fromString(longContent, 'long.txt');

        const result = await api.uploadFile({file});

        expect(result.contentPreview.length).toBeLessThanOrEqual(103); // 100 chars + "..."
        expect(result.contentPreview).toContain('...');
    });

    test('upload PDF file', async () => {
        const pdf = GGTestFile.pdf('document.pdf');

        const result = await api.uploadFile({file: pdf});

        expect(result.fileName).toBe('document.pdf');
        expect(result.mimeType).toBe('application/pdf');
        expect(result.contentPreview).toBe('[binary]');
    });

    // -------------------------------------------------
    // Download tests (DOWNLOAD_POST)
    // -------------------------------------------------

    test('download text file via POST returns correct file', async () => {
        const result: GGFile = await api.downloadFile({
            content: 'Hello, Download!',
            fileName: 'greeting.txt',
            mimeType: 'text/plain'
        });

        expect(result.name).toBe('greeting.txt');
        expect(result.mimeType).toBe('text/plain');
        const text = await result.text();
        expect(text).toBe('Hello, Download!');
    });

    test('download JSON file via POST returns correct content', async () => {
        const jsonContent = '{"key":"value","num":42}';
        const result: GGFile = await api.downloadFile({
            content: jsonContent,
            fileName: 'data.json',
            mimeType: 'application/json'
        });

        expect(result.name).toBe('data.json');
        expect(result.mimeType).toBe('application/json');
        const text = await result.text();
        expect(text).toBe(jsonContent);
    });

    // -------------------------------------------------
    // Download tests (DOWNLOAD_GET)
    // -------------------------------------------------

    test('download file by ID via GET returns correct file', async () => {
        const result: GGFile = await api.downloadById({id: 'txt-1'});

        expect(result.name).toBe('hello.txt');
        expect(result.mimeType).toBe('text/plain');
        const text = await result.text();
        expect(text).toBe('Hello from download!');
    });

    test('download JSON file by ID via GET returns correct file', async () => {
        const result: GGFile = await api.downloadById({id: 'json-1'});

        expect(result.name).toBe('data.json');
        expect(result.mimeType).toBe('application/json');
        const text = await result.text();
        expect(text).toBe('{"key":"value"}');
    });

    test('download non-existent file by ID returns SERVER_ERROR', async () => {
        await api
            .downloadById({id: 'nonexistent'})
            .toBeError(SERVER_ERROR);
    });

});

// Streams a multipart body with one `size`-byte "file" part (no filename), reusing one buffer, so the client holds next to nothing.
function postMultipartStream(path: string, size: number): Promise<{status: number, body: string}> {
    const url = new URL(path, GG_TEST_RUNNER.get().discoveryServer.getRoutingUrl("FileUploadTestApi"));
    const boundary = "grest-test-boundary";
    return new Promise((resolve, reject) => {
        const req = http.request(url, {
            method: "POST",
            headers: {"Content-Type": `multipart/form-data; boundary=${boundary}`, "Transfer-Encoding": "chunked"},
        }, res => {
            let body = "";
            res.setEncoding("utf8").on("data", (part: string) => body += part);
            res.on("end", () => resolve({status: res.statusCode ?? 0, body}));
        });
        req.on("error", reject);
        req.write(`--${boundary}\r\nContent-Disposition: form-data; name="file"\r\nContent-Type: application/octet-stream\r\n\r\n`);
        const chunk = Buffer.alloc(Math.min(1024 * 1024, size), 1);
        let sent = 0;
        const pump = () => {
            while (sent < size) {
                const piece = chunk.subarray(0, Math.min(chunk.length, size - sent));
                sent += piece.length;
                if (!req.write(piece)) return void req.once("drain", pump);
            }
            req.end(`\r\n--${boundary}--\r\n`);
        };
        pump();
    });
}
