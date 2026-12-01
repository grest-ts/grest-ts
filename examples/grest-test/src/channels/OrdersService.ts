import {GGChannelFrame} from "@grest-ts/channels"
import {GGLog} from "@grest-ts/logger"
import {NOT_FOUND} from "@grest-ts/schema"
import {CHANNEL_USER, ChannelUser, MyNoticesChannel, Order, OrderListChannel} from "../api/ChannelsExampleApi"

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

/** Each channel's server side: who may subscribe to what, and the state a subscriber gets first. */
export function orderChannels(store: OrderStore) {
    return [
        OrderListChannel.handle<ChannelUser>({
            resolve: ({listId}, user) => {
                if (!store.canRead(user, listId)) throw new NOT_FOUND()
                return {key: {tenant: user.tenant, listId}, tags: {user: user.user}}
            },
            snapshot: ({tenant, listId}) => ({orders: store.list(tenant, listId)}),
        }),
        MyNoticesChannel.handle<ChannelUser>({
            resolve: (_params, user) => ({key: {user: user.user}}),
        }),
    ]
}

export type Publish = (frames: GGChannelFrame[]) => Promise<void>

export class OrdersApiImpl {
    private readonly store: OrderStore
    private readonly publish: Publish

    constructor(store: OrderStore, publish: Publish) {
        this.store = store
        this.publish = publish
    }

    public create = async ({listId, title}: {listId: number, title: string}): Promise<Order> => {
        const {tenant} = CHANNEL_USER.assert()
        const order = this.store.add(tenant, listId, title)
        const list = OrderListChannel.frame({tenant, listId}, {version: {id: order.id, v: order.version}})
        await this.send(list.upserted(order), list.resync())
        return order
    }

    public remove = async ({listId, id}: {listId: number, id: number}): Promise<void> => {
        const {tenant} = CHANNEL_USER.assert()
        if (!this.store.remove(tenant, listId, id)) throw new NOT_FOUND()
        const list = OrderListChannel.frame({tenant, listId})
        await this.send(list.removed({id}), list.resync())
    }

    public notice = async ({user}: {user: string}): Promise<void> => {
        const notices = MyNoticesChannel.frame({user})
        await this.send(notices.changed(), notices.resync())
    }

    public revokeAccess = async ({listId, user}: {listId: number, user: string}): Promise<void> => {
        const {tenant} = CHANNEL_USER.assert()
        this.store.revoke(tenant, listId, user)
        await this.publish([OrderListChannel.frame({tenant, listId}).revoke({user})])
    }

    /** A live update never fails the business operation. If its outcome is unknown, subscribers resync instead. */
    private async send(frame: GGChannelFrame, resync: GGChannelFrame): Promise<void> {
        try {
            await this.publish([frame])
        } catch (error) {
            GGLog.warn(this, "Channel publish failed; asking subscribers to resync", error instanceof Error ? error : new Error(String(error)))
            await this.publish([resync]).catch(e => GGLog.warn(this, "Channel resync publish failed too", e instanceof Error ? e : new Error(String(e))))
        }
    }
}
