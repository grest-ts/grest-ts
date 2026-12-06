import {GGHttpSchema} from "@grest-ts/http"
import {GGFileUpload, GGFileDownload} from "@grest-ts/http-file"
import {GGContractClass, IsArray, IsLiteral, IsNumber, IsObject, IsString, IsUnion, GG_NO_PERMISSIONS, PAYLOAD_TOO_LARGE } from "@grest-ts/schema";
import {IsFile} from "@grest-ts/schema-file";

// ---------------------------------------------------------
// Type Schemas
// ---------------------------------------------------------

// Single file upload
export const IsUploadFileRequest = IsObject({
    file: IsFile,
    description: IsString.orUndefined
})
export type UploadFileRequest = typeof IsUploadFileRequest.infer

export const IsUploadFileResponse = IsObject({
    fileName: IsString,
    mimeType: IsString,
    size: IsNumber,
    contentPreview: IsString, // First 100 chars of text content or "[binary]"
    description: IsString.orUndefined
})
export type UploadFileResponse = typeof IsUploadFileResponse.infer

// Multiple files + JSON metadata
export const IsUploadMultipleRequest = IsObject({
    files: IsArray(IsFile),
    metadata: IsObject({
        tags: IsArray(IsString),
        category: IsString
    })
})
export type UploadMultipleRequest = typeof IsUploadMultipleRequest.infer

export const IsUploadMultipleResponse = IsObject({
    uploadedFiles: IsArray(IsObject({
        fileName: IsString,
        mimeType: IsString,
        size: IsNumber
    })),
    metadata: IsObject({
        tags: IsArray(IsString),
        category: IsString
    })
})
export type UploadMultipleResponse = typeof IsUploadMultipleResponse.infer

// Image upload with constraints
export const IsUploadImageRequest = IsObject({
    image: IsFile.accept('image/*').maxSize(5 * 1024 * 1024) // 5MB max, images only
})
export type UploadImageRequest = typeof IsUploadImageRequest.infer

export const IsUploadImageResponse = IsObject({
    fileName: IsString,
    mimeType: IsString,
    size: IsNumber
})
export type UploadImageResponse = typeof IsUploadImageResponse.infer

// File inside a discriminated union — see test.
export const IsUploadViaUnionRequest = IsObject({
    secret: IsUnion(
        IsObject({via: IsLiteral("file"), file: IsFile}),
        IsObject({via: IsLiteral("text"), text: IsString})
    )
})
export type UploadViaUnionRequest = typeof IsUploadViaUnionRequest.infer

export const IsUploadViaUnionResponse = IsObject({
    via: IsString,
    contentPreview: IsString
})
export type UploadViaUnionResponse = typeof IsUploadViaUnionResponse.infer

// Download request schemas
export const IsDownloadFileRequest = IsObject({
    content: IsString,
    fileName: IsString,
    mimeType: IsString
})
export type DownloadFileRequest = typeof IsDownloadFileRequest.infer

export const IsDownloadByIdRequest = IsObject({
    id: IsString
})
export type DownloadByIdRequest = typeof IsDownloadByIdRequest.infer

// ---------------------------------------------------------
// Contract & API Interface
// ---------------------------------------------------------

export const FileUploadTestApiContract = new GGContractClass("FileUploadTestApi", {
    // Basic single file upload
    uploadFile: {
        input: IsUploadFileRequest,
        success: IsUploadFileResponse,
        permission: GG_NO_PERMISSIONS
    },
    // Multiple files with JSON metadata
    uploadMultiple: {
        input: IsUploadMultipleRequest,
        success: IsUploadMultipleResponse,
        permission: GG_NO_PERMISSIONS
    },
    // Image-only upload with size constraint
    uploadImage: {
        input: IsUploadImageRequest,
        success: IsUploadImageResponse,
        errors: [PAYLOAD_TOO_LARGE],
        permission: GG_NO_PERMISSIONS,
        maxBodyBytes: 8 * 1024 * 1024
    },
    uploadViaUnion: {
        input: IsUploadViaUnionRequest,
        success: IsUploadViaUnionResponse,
        permission: GG_NO_PERMISSIONS
    },
    // Download file (POST with JSON body, returns raw file)
    downloadFile: {
        input: IsDownloadFileRequest,
        success: IsFile,
        permission: GG_NO_PERMISSIONS
    },
    // Download file by ID (GET with query params, returns raw file)
    downloadById: {
        input: IsDownloadByIdRequest,
        success: IsFile,
        permission: GG_NO_PERMISSIONS
    }
})

export const FileUploadTestApi = new GGHttpSchema({
    contract: FileUploadTestApiContract,
    pathPrefix: "api/file-upload-test",
    routes: {
        uploadFile: GGFileUpload.POST("upload"),
        uploadMultiple: GGFileUpload.POST("upload-multiple"),
        uploadImage: GGFileUpload.POST("upload-image"),
        uploadViaUnion: GGFileUpload.POST("upload-via-union"),
        downloadFile: GGFileDownload.POST("download"),
        downloadById: GGFileDownload.GET("download-by-id")
    },
})
