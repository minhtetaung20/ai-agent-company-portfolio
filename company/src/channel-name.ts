export const CAPY_CURRENT_ID = "capy-chapters";
export const CAPY_HANDLE = "@capy_chapters";
export const CAPY_CURRENT_NAME = "Capy Chapters";

export type ChannelAlias = {
  heading: string;
  handle?: string;
  note?: string;
};

export function channelAlias(channel: { channelId: string; name: string }): ChannelAlias {
  const recorded = channel.name.replaceAll("\u2019", "'").replaceAll("\u2018", "'");
  if (channel.channelId === "capy-life" || recorded === "Capy's Life") {
    return {
      heading: CAPY_CURRENT_NAME,
      handle: CAPY_HANDLE,
      note: `Recorded id ${channel.channelId}. Recorded name ${channel.name}. Current id ${CAPY_CURRENT_ID}. Handle ${CAPY_HANDLE}.`,
    };
  }
  if (channel.channelId === CAPY_CURRENT_ID) {
    return { heading: channel.name, handle: CAPY_HANDLE };
  }
  return { heading: channel.name };
}

export function taskAlias(taskId: string): string | undefined {
  if (taskId === "capy-life-pilot-001") {
    return `Recorded id capy-life-pilot-001. Current channel is ${CAPY_CURRENT_ID}. Handle ${CAPY_HANDLE}.`;
  }
  return undefined;
}
