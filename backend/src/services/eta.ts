function distanceKm(
  latitude1: number,
  longitude1: number,
  latitude2: number,
  longitude2: number,
): number {
  const radians = (degrees: number) => (degrees * Math.PI) / 180;
  const latitudeDifference = radians(latitude2 - latitude1);
  const longitudeDifference = radians(longitude2 - longitude1);
  const value =
    Math.sin(latitudeDifference / 2) ** 2 +
    Math.cos(radians(latitude1)) *
      Math.cos(radians(latitude2)) *
      Math.sin(longitudeDifference / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(value), Math.sqrt(1 - value));
}

export function travelMinutes(
  latitude: number,
  longitude: number,
  restaurantLatitude: number,
  restaurantLongitude: number,
): number {
  return Math.ceil(
    (distanceKm(latitude, longitude, restaurantLatitude, restaurantLongitude) / 20) * 60,
  );
}
