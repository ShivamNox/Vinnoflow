import mongoose from "mongoose";
import { createModelAdapter } from "../../../config/localStore.js";

const BOT = createModelAdapter(mongoose.model("BOT", new mongoose.Schema({ folderId: String })));

const ActiveChannel = createModelAdapter(mongoose.model(
  "ActiveChannel",
  new mongoose.Schema({
    channelId: { type: String, unique: true },
    folderId: String,
  }),
));

export { BOT, ActiveChannel };
