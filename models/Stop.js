import mongoose from 'mongoose';

export const STOP_TYPES = ['gas', 'fast_food', 'restaurant', 'restroom', 'rest_area', 'travel_center'];

const stopSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, 'Name is required'],
      trim: true,
      maxlength: [200, 'Name must be 200 characters or fewer'],
    },
    type: {
      type: String,
      required: [true, 'Type is required'],
      enum: {
        values: STOP_TYPES,
        message: "Type must be 'gas', 'fast_food', 'restaurant', 'restroom', 'rest_area', or 'travel_center'",
      },
    },
    address: {
      type: String,
      trim: true,
      maxlength: [200, 'Address must be 200 characters or fewer'],
    },
    latitude: {
      type: Number,
      required: [true, 'Latitude is required'],
      min: [-90, 'Latitude must be between -90 and 90'],
      max: [90, 'Latitude must be between -90 and 90'],
    },
    longitude: {
      type: Number,
      required: [true, 'Longitude is required'],
      min: [-180, 'Longitude must be between -180 and 180'],
      max: [180, 'Longitude must be between -180 and 180'],
    },
    note: {
      type: String,
      trim: true,
      maxlength: [200, 'Note must be 200 characters or fewer'],
    },
    owner: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
  },
  { timestamps: true }
);

export default mongoose.model('Stop', stopSchema);
