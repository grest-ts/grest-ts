import {GGChannelFrame, GGChannelKey, GGChannelResolved, GGChannelSnapshot} from "@grest-ts/channels"
import {GGLog} from "@grest-ts/logger"
import {NOT_FOUND} from "@grest-ts/schema"
import {ChannelUser, IsOrderListParams, MyNoticesChannel, Order, OrderListChannel} from "../api/ChannelsExampleApi"

/** In-memory orders per tenant list. List 99 is nobody's. */
export class OrderStore {
    private readonly lists = new Map<string, Order[]>()
    private readonly revoked = new Set<string>()
    private nextId = 1

    public list(tenant: string, listId: number): Order[] {
        return [...this.lists.get(tenant + ":" + listId) ?? []]
    }

    public add(tenant: string, listId: number, title: string): Order {
        const order = {id: this.nextId++, title, version: 1}
        const key = tenant + ":" + listId
        this.lists.set(key, [...this.lists.get(key) ?? [], order])
        return order
    }

    public remove(tenant: string, listId: number, id: number): boolean {
        const key = tenant + ":" + listId
        const before = this.lists.get(key) ?? []
        const after = before.filter(o => o.id !== id)
        this.lists.set(key, after)
        return before.length !== after.length
    }

    public canRead(user: ChannelUser, listId: number): boolean {
        return listId !== 99 && !this.revoked.has(user.tenant + ":" + listId + ":" + user.user)
    }

    public revoke(tenant: string, listId: number, user: string): void {
        this.revoked.add(tenant + ":" + listId + ":" + user)
    }
}

/** The answers the socket server asks for, wherever they are served from. */
export class OrderChannelHooks {
    private readonly store: OrderStore

    constructor(store: OrderStore) {
        this.store = store
    }

    public resolve = async (channel: string, params: unknown, user: ChannelUser): Promise<GGChannelResolved> => {
        switch (channel) {
            case OrderListChannel.name: {
                const {listId} = IsOrderListParams.parse(params)
                if (!this.store.canRead(user, listId)) throw new NOT_FOUND()
                return {key: OrderListChannel.keyOf({tenant: user.tenant, listId}), tags: {user: user.user}}
            }
            case MyNoticesChannel.name:
                return {key: MyNoticesChannel.keyOf({user: user.user}), tags: {user: user.user}}
            default:
                throw new NOT_FOUND()
        }
    }

    public snapshot = async (channel: string, key: GGChannelKey): Promise<GGChannelSnapshot> => {
        switch (channel) {
            case OrderListChannel.name: {
                const {tenant, listId} = OrderListChannel.parseKey(key)
                return OrderListChannel.snapshotOf({orders: this.store.list(tenant, listId)})
            }
            case MyNoticesChannel.name:
                return GGChannelSnapshot.none
            default:
                throw new NOT_FOUND()
        }
    }
}

export type Publish = (frames: GGChannelFrame[]) => Promise<void>

export class OrdersApiImpl {
    private readonly store: OrderStore
    private readonly publish: Publish

    constructor(store: OrderStore, publish: Publish) {
        this.store = store
        this.publish = publish
    }

    public create = async ({tenant, listId, title}: {tenant: string, listId: number, title: string}): Promise<Order> => {
        const order = this.store.add(tenant, listId, title)
        await this.send(OrderListChannel.frame({tenant, listId}, {version: order.version}).upserted(order), () => OrderListChannel.frame({tenant, listId}).resync())
        return order
    }

    public remove = async ({tenant, listId, id}: {tenant: string, listId: number, id: number}): Promise<void> => {
        if (!this.store.remove(tenant, listId, id)) throw new NOT_FOUND()
        await this.send(OrderListChannel.frame({tenant, listId}).removed({id}), () => OrderListChannel.frame({tenant, listId}).resync())
    }

    public notice = async ({user}: {user: string}): Promise<void> => {
        await this.send(MyNoticesChannel.frame({user}).changed(), () => MyNoticesChannel.frame({user}).resync())
    }

    public revokeAccess = async ({tenant, listId, user}: {tenant: string, listId: number, user: string}): Promise<void> => {
        this.store.revoke(tenant, listId, user)
        await this.publish([OrderListChannel.frame({tenant, listId}).revoke({user})])
    }

    /** A live update never fails the business operation. If its outcome is unknown, subscribers resync instead. */
    private async send(frame: GGChannelFrame, resync: () => GGChannelFrame): Promise<void> {
        try {
            await this.publish([frame])
        } catch (error) {
            GGLog.warn(this, "Channel publish failed; asking subscribers to resync", error instanceof Error ? error : new Error(String(error)))
            await this.publish([resync()]).catch(e => GGLog.warn(this, "Channel resync publish failed too", e instanceof Error ? e : new Error(String(e))))
        }
    }
}
