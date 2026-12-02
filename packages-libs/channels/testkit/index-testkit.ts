export {GGChannelsTestBus} from "./GGChannelsTestBus";
export {GGTestSelectorChannels, GGChannelsTestAction} from "./GGTestSelectorChannels";
export type {GGChannelFeed, GGChannelFeedEvent, GGChannelCallOn, GGChannelSubscribeAction, GGChannelReconnectAction, GGChannelRefusal} from "./GGChannelSchema.callOn";

// Extensions - patch prototypes, not exported
import "./GGChannelMemoryBus.test-routing";
import "./GGChannelSchema.callOn";
