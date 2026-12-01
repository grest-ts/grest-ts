export {GGChannelsTestBus, GGChannelsTest} from "./GGChannelsTestBus";
export type {GGChannelFeed, GGChannelFeedEvent, GGChannelCallOn, GGChannelSubscribeAction} from "./GGChannelSchema.callOn";

// Extensions - patch prototypes, not exported
import "./GGChannelMemoryBus.test-routing";
import "./GGChannelSchema.callOn";
