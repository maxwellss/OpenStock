import { Schema, model, models, type Model } from 'mongoose';

// What a user picked in "My chart". Settings follow the user across every stock; lines belong to one stock.
export interface IChartSettings {
    userId: string;
    interval: string;
    indicators: string[];
}

const ChartSettingsSchema = new Schema<IChartSettings>({
    userId: { type: String, required: true, unique: true },
    interval: { type: String, required: true },
    indicators: { type: [String], default: [] },
});

export interface IChartLine {
    userId: string;
    symbol: string;
    lineId: string;
    tool: string;
    points: { timestamp?: number; value?: number }[];
}

// One document per line, so two open tabs or devices never overwrite each other's lines
const ChartLineSchema = new Schema<IChartLine>({
    userId: { type: String, required: true },
    symbol: { type: String, required: true },
    lineId: { type: String, required: true },
    tool: { type: String, required: true },
    points: [{ _id: false, timestamp: Number, value: Number }],
});
ChartLineSchema.index({ userId: 1, symbol: 1, lineId: 1 }, { unique: true });

export const ChartSettingsModel = (models?.ChartSettings as Model<IChartSettings>) || model<IChartSettings>('ChartSettings', ChartSettingsSchema);
export const ChartLineModel = (models?.ChartLine as Model<IChartLine>) || model<IChartLine>('ChartLine', ChartLineSchema);
