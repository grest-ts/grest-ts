import {GGHttp, GGHttpServer} from "@grest-ts/http"
import {GGRuntime} from "@grest-ts/runtime"
import {RootSuccessApi} from "./api/RootSuccessApi"

class RootSuccessImpl {
    public zero = async (): Promise<number> => 0
    public no = async (): Promise<boolean> => false
    public empty = async (): Promise<string> => ""
    public nothing = async (): Promise<string | null> => null
}

export class RootSuccessRuntime extends GGRuntime {
    public static readonly NAME = "root-success"

    protected compose(): void {
        new GGHttp(new GGHttpServer()).http(RootSuccessApi, new RootSuccessImpl())
    }
}

RootSuccessRuntime.cli(import.meta.url).then()
